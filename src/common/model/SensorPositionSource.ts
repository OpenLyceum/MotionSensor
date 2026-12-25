import { SENSOR_POSITION_SOURCE_SETTINGS } from "../../MotionSensorConstants.js";
/**
 * SensorPositionSource.ts
 *
 * The Motion Sensor screen's source: a PASCO Wireless Motion Sensor (PS-3219)
 * reached directly over Web Bluetooth or WebUSB using its small PASCO wire
 * protocol.
 *
 * ── Either transport, polled or streamed ──────────────────────────────────────
 * Web Bluetooth and WebUSB carry the same PASCO packets, so `connect()` takes
 * the transport as an argument and everything below this class is shared.
 * Sampling begins only when a recording starts and stops when it ends,
 * silencing the ultrasonic transducer in between while leaving the connection
 * ready. One `readEchoTime` is one round trip; where the transport can carry a
 * stream the device keeps time itself instead and pushes samples — see
 * `startSampling`.
 *
 * ── What the device measures, and what this publishes ─────────────────────────
 * The device answers with an echo time, and nothing else. Everything a student
 * can change about the reading is applied here, on the host, in one place and in
 * one order:
 *
 *   echo time ─▶ distance ─▶ range gate ─▶ − zero offset ─▶ × sign ─▶ published
 *
 * That is the same set of adjustments PASCO's own software offers (Change Sign,
 * Zero Sensor Now, Zero at Start, Range), and it is applied in the same order:
 * an offset captured with the sign flipped still zeroes where the student stood.
 * Diagnostics deliberately report the *raw* distance, before any of it — that is
 * the number that tells you whether the hardware is answering.
 *
 * ── Errors never reach the caller ─────────────────────────────────────────────
 * `connect()` resolves even when it fails. Connection outcomes are UI state, not
 * exceptions: the button listener stays synchronous (so the browser still sees a
 * user gesture), and every outcome lands on `connectionStateProperty` /
 * `errorProperty` where the panel can render it. A cancelled device
 * picker is not a failure — it returns to DISCONNECTED with no message.
 *
 * ── A reading has a time ──────────────────────────────────────────────────────
 * Readings do not arrive evenly, so each is stored with the time it was taken
 * and `getPositionAt` interpolates between neighbours. Two readings too far
 * apart are not joined: whatever the student did in between was not measured. A
 * missed echo and a silent sensor look the same from there — no position.
 */

import { BooleanProperty, NumberProperty, Property, type TReadOnlyProperty } from "scenerystack/axon";
import { toFixed } from "scenerystack/dot";
import {
  DEFAULT_POLL_INTERVAL_MS,
  MAXIMUM_CONSECUTIVE_FAILURES,
  POSITION_MEASUREMENT,
  SENSOR_REPORTED_RANGE_M,
} from "../../MotionSensorConstants.js";
import MotionSensorNamespace from "../../MotionSensorNamespace.js";
import { ConnectionState, type ConnectionStateValue } from "./ConnectionState.js";
import { BluetoothMotionSensor } from "./hardware/BluetoothMotionSensor.js";
import { DeviceSelectionCancelled, type TMotionSensorDevice } from "./hardware/MotionSensorDevice.js";
import { echoTimeToMetres } from "./hardware/PascoMotionProtocol.js";
import { UsbMotionSensor } from "./hardware/UsbMotionSensor.js";
import { PositionSourceType, type PositionSourceTypeValue, type TPositionSource } from "./PositionSource.js";
import { ReadingTimeline } from "./ReadingTimeline.js";
import { SensorRange, type SensorRangeValue } from "./SensorRange.js";
import { adjustReading, isEchoInRange } from "./sensorMeasurement.js";

/** The two ways a PS-3219 can be reached from a browser. */
export const SensorTransport = {
  BLUETOOTH: "bluetooth",
  USB: "usb",
} as const;

export type SensorTransportValue = (typeof SensorTransport)[keyof typeof SensorTransport];

/** The kinds of failure the panel can explain. */
export const SensorError = {
  /** The connection could not be made. */
  CONNECT_FAILED: "connectFailed",
  /** Connected, but the sensor has stopped answering. */
  NOT_RESPONDING: "notResponding",
  /** The link dropped. */
  DISCONNECTED: "disconnected",
} as const;

export type SensorErrorValue = (typeof SensorError)[keyof typeof SensorError];

/** One-shot reads tried by {@link SensorPositionSource.zeroNow} before it gives up. */
const ZERO_NOW_ATTEMPTS: number = SENSOR_POSITION_SOURCE_SETTINGS.ZERO_NOW_ATTEMPTS;

/**
 * How long a stream may say nothing before the recording gives up on it.
 * Long enough to cover a slow first sample, short enough that a short
 * recording still gets a trace.
 */
const STREAM_SILENCE_TIMEOUT_MS: number = SENSOR_POSITION_SOURCE_SETTINGS.STREAM_SILENCE_TIMEOUT_MS;

/**
 * Sample periods of silence tolerated, so a period raised with
 * `?pollIntervalMs=` is not mistaken for a dead stream.
 */
const STREAM_SILENCE_PERIODS: number = SENSOR_POSITION_SOURCE_SETTINGS.STREAM_SILENCE_PERIODS;

export type SensorPositionSourceOptions = {
  /**
   * Sample period in milliseconds — the poll period, or the period the device
   * is asked to keep when it is streaming. Overridable from a query parameter.
   */
  readonly pollIntervalMs?: number;
  /**
   * Let a transport that can carry a stream put the device on its own clock.
   * False polls everywhere; transports without a stream poll regardless.
   */
  readonly streamingEnabled?: boolean;
  /** USB bring-up switches; ignored on Bluetooth. */
  readonly usbProbeOnly?: boolean;
  readonly usbAcceptAllDevices?: boolean;
  /**
   * When true, publishes the raw echo time and calculated position.
   */
  readonly diagnosticsEnabledProperty?: TReadOnlyProperty<boolean>;
};

export class SensorPositionSource implements TPositionSource {
  public readonly sourceType: PositionSourceTypeValue = PositionSourceType.MOTION_SENSOR;

  /** Where the sensor last saw the student, in metres, after the adjustments below. */
  public readonly sensorPositionProperty: NumberProperty;

  /**
   * The same reading before the zero offset and the sign, in metres from the
   * sensor's face. This is where the student really stands, so the track is
   * drawn from it.
   */
  public readonly distanceProperty: NumberProperty;

  /** Whether an echo has come back since the connection was made. */
  public readonly hasPositionProperty: BooleanProperty;

  /**
   * Which echoes to believe. See {@link SensorRange}: on the device this is a
   * gain ramp, here it is an acceptance window.
   */
  public readonly rangeProperty: Property<SensorRangeValue>;

  /**
   * Negates the reading, so walking away from the sensor reads as *decreasing*
   * position. What the cart-and-track convention wants when the origin is at the
   * far end of the track.
   */
  public readonly changeSignProperty: BooleanProperty;

  /**
   * When true, the first reading of each run becomes the new zero, so a student
   * can stand where they like and record displacement from there.
   */
  public readonly zeroAtStartProperty: BooleanProperty;

  /** Distance subtracted from every reading, in metres. Zero until one is captured. */
  public readonly zeroOffsetProperty: NumberProperty;

  /** True when the last {@link zeroNow} got no reading and so changed nothing. */
  public readonly zeroFailedProperty: BooleanProperty;

  public readonly connectionStateProperty: Property<ConnectionStateValue>;

  /**
   * What went wrong, or null when nothing has. A kind rather than a message, so
   * the panel can say it in the student's language; the browser's own wording
   * goes to {@link diagnosticsProperty}.
   */
  public readonly errorProperty: Property<SensorErrorValue | null>;

  /** Advertised name of the connected device, or null. */
  public readonly deviceNameProperty: Property<string | null>;

  /**
   * What the device says it can measure, captured at connect time. Empty until
   * connected. Shown only with diagnostics on — if this is empty on a connected
   * device, the datasheet lookup failed and no reading will ever arrive.
   */
  public readonly measurementListProperty: Property<string>;

  /**
   * The last raw reading, formatted for display, including the distinction
   * between a null (no answer) and a 0 (an answer of zero — usually nothing
   * within the sensor's 0.15–4 m range to echo off).
   */
  public readonly diagnosticsProperty: Property<string>;

  private readonly availableProperty: BooleanProperty;

  private readonly pollIntervalMs: number;
  private readonly streamingEnabled: boolean;
  private readonly usbProbeOnly: boolean;
  private readonly usbAcceptAllDevices: boolean;
  private readonly diagnosticsEnabledProperty: TReadOnlyProperty<boolean> | null;
  private readonly republishAdjusted: () => void;

  private device: TMotionSensorDevice | null = null;

  /** Last distance the device actually reported, before any adjustment. Null before the first one. */
  private lastRawDistanceM: number | null = null;

  /** Set by {@link startSampling} when zero-at-start is on; the next accepted reading consumes it. */
  private zeroOnNextReading = false;

  /** The current run's readings and when they were taken. */
  private readonly timeline: ReadingTimeline;

  private pollTimerId: ReturnType<typeof setInterval> | null = null;
  /** The one-shot read in flight, if any. The device refuses a second one. */
  private pendingRead: Promise<number> | null = null;
  private isStreaming = false;
  /** Whether a recording has asked for readings, whichever mechanism is serving it. */
  private samplingRequested = false;
  /** Restarted by every pushed sample; fires only after a stream has gone quiet. */
  private streamWatchdogId: ReturnType<typeof setTimeout> | null = null;
  private samplesSinceStreamStart = 0;
  /** Changes at every start and stop, so late answers to an old run are ignored. */
  private samplingGeneration = 0;
  private consecutiveFailures = 0;
  private diagnosticsStartTimeMs = 0;

  public constructor(providedOptions?: SensorPositionSourceOptions) {
    this.pollIntervalMs = providedOptions?.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
    this.streamingEnabled = providedOptions?.streamingEnabled !== false;
    this.usbProbeOnly = providedOptions?.usbProbeOnly === true;
    this.usbAcceptAllDevices = providedOptions?.usbAcceptAllDevices === true;
    this.diagnosticsEnabledProperty = providedOptions?.diagnosticsEnabledProperty ?? null;

    // The published value can be negative (sign flipped) or beyond the track
    // (zeroed from the far end), so its range is the sensor's reach either way
    // round rather than the track's 0-2 m. The view keeps the walker on the
    // track; the graph scales to whatever was recorded.
    this.sensorPositionProperty = new NumberProperty(0, { range: SENSOR_REPORTED_RANGE_M, units: "m" });
    this.distanceProperty = new NumberProperty(0, { units: "m" });
    this.hasPositionProperty = new BooleanProperty(false);
    this.timeline = new ReadingTimeline(this.pollIntervalMs);
    this.rangeProperty = new Property<SensorRangeValue>(SensorRange.LONG);
    this.changeSignProperty = new BooleanProperty(false);
    this.zeroAtStartProperty = new BooleanProperty(false);
    this.zeroOffsetProperty = new NumberProperty(0, { units: "m" });
    this.zeroFailedProperty = new BooleanProperty(false);
    this.connectionStateProperty = new Property<ConnectionStateValue>(ConnectionState.DISCONNECTED);
    this.errorProperty = new Property<SensorErrorValue | null>(null);
    this.deviceNameProperty = new Property<string | null>(null);
    this.availableProperty = new BooleanProperty(false);
    this.measurementListProperty = new Property<string>("");
    this.diagnosticsProperty = new Property<string>("");
    // An adjustment changes what the last reading *means*, so republish it at
    // once rather than leaving a stale number on screen until the next poll —
    // and polling only runs during a recording, so there may not be a next one.
    this.republishAdjusted = () => {
      if (this.lastRawDistanceM !== null) {
        this.publishDistance(this.lastRawDistanceM);
      }
    };
    this.changeSignProperty.lazyLink(this.republishAdjusted);
    this.zeroOffsetProperty.lazyLink(this.republishAdjusted);
  }

  public get positionProperty(): TReadOnlyProperty<number> {
    return this.sensorPositionProperty;
  }

  public get isAvailableProperty(): TReadOnlyProperty<boolean> {
    return this.availableProperty;
  }

  public getPositionAt(time: number): number | null | undefined {
    return this.timeline.getPositionAt(time);
  }

  /** Forgets the last reading, so an old position is never shown as a new one. */
  private clearReading(): void {
    this.lastRawDistanceM = null;
    this.hasPositionProperty.value = false;
    this.zeroFailedProperty.value = false;
    this.sensorPositionProperty.reset();
    this.distanceProperty.reset();
  }

  /**
   * Lets go of the current device and closes its link. The reference is dropped
   * first, so nothing the old link does afterwards is mistaken for the new one.
   * Never rejects: a link that will not close leaves nothing useful to do.
   */
  private async releaseDevice(): Promise<void> {
    const device = this.device;
    this.device = null;
    try {
      await device?.disconnect();
    } catch {
      // The device may already be gone.
    }
  }

  /** Ends the connection because of a failure, and closes the link behind it. */
  private fail(error: SensorErrorValue): void {
    this.stopSampling();
    this.releaseDevice().catch(() => undefined);
    // Before the reading is cleared, so a recording in progress ends first.
    this.availableProperty.value = false;
    this.clearReading();
    this.deviceNameProperty.value = null;
    this.measurementListProperty.value = "";
    this.connectionStateProperty.value = ConnectionState.ERROR;
    this.errorProperty.value = error;
  }

  /**
   * Opens the browser's device picker for the given transport and connects.
   * Never rejects.
   *
   * The transport is an argument rather than a constructor option because the
   * panel offers both and the student picks one at the moment of connecting.
   * The device picker is invoked before the first await so the browser still
   * recognizes the Connect button's user gesture.
   */
  public async connect(transport: SensorTransportValue = SensorTransport.BLUETOOTH): Promise<void> {
    if (this.connectionStateProperty.value === ConnectionState.CONNECTING) {
      return;
    }

    // Not awaited: the picker below must open from the button's own call stack.
    this.stopSampling();
    this.releaseDevice().catch(() => undefined);
    this.availableProperty.value = false;
    this.clearReading();
    this.connectionStateProperty.value = ConnectionState.CONNECTING;
    this.errorProperty.value = null;

    const handleUnexpectedDisconnect = () => {
      // Only the device in use may end the connection; an old one may not.
      if (this.device === device) {
        this.fail(SensorError.DISCONNECTED);
      }
    };
    const device: TMotionSensorDevice =
      transport === SensorTransport.USB
        ? new UsbMotionSensor(handleUnexpectedDisconnect, {
            probeOnly: this.usbProbeOnly,
            acceptAllDevices: this.usbAcceptAllDevices,
            logDetails: this.diagnosticsEnabledProperty?.value === true,
          })
        : new BluetoothMotionSensor(handleUnexpectedDisconnect);
    this.device = device;

    try {
      await device.connect();
    } catch (error) {
      if (this.device !== device) {
        // Dropped, or already reported as a failure, while connecting.
        await device.disconnect().catch(() => undefined);
        return;
      }
      if (error instanceof DeviceSelectionCancelled) {
        await this.releaseDevice();
        this.connectionStateProperty.value = ConnectionState.DISCONNECTED;
        return;
      }
      this.diagnosticsProperty.value = error instanceof Error ? error.message : String(error);
      this.fail(SensorError.CONNECT_FAILED);
      return;
    }
    if (this.device !== device) {
      await device.disconnect().catch(() => undefined);
      return;
    }

    this.deviceNameProperty.value = device.name;
    this.measurementListProperty.value = POSITION_MEASUREMENT;
    this.connectionStateProperty.value = ConnectionState.CONNECTED;
    // A probed device is connected but never sampled (startSampling refuses),
    // so it is not a source to record from: offering Record would start a run
    // that waits for a first reading forever.
    this.availableProperty.value = !this.usbProbeOnly;
    this.consecutiveFailures = 0;
    this.diagnosticsStartTimeMs = performance.now();

    if (this.usbProbeOnly) {
      // The whole point of a probe is that the device is left untouched.
      this.diagnosticsProperty.value = device.diagnosticText ?? "probe complete";
    }
  }

  /** Tears the link down deliberately. Never rejects. */
  public async disconnect(): Promise<void> {
    this.stopSampling();
    this.availableProperty.value = false;
    await this.releaseDevice();
    this.clearReading();
    this.deviceNameProperty.value = null;
    this.measurementListProperty.value = "";
    this.diagnosticsProperty.value = "";
    this.errorProperty.value = null;
    this.connectionStateProperty.value = ConnectionState.DISCONNECTED;
  }

  public startSampling(): void {
    if (this.samplingRequested || this.usbProbeOnly) {
      return;
    }
    this.samplingRequested = true;
    this.samplingGeneration += 1;
    const generation = this.samplingGeneration;
    this.timeline.clear();
    this.zeroFailedProperty.value = false;
    // Each run gets the full allowance of failed reads.
    this.consecutiveFailures = 0;
    // Zero-at-start is armed rather than applied: the offset is whatever the
    // *first accepted reading* of this run turns out to be, which is where the
    // student was standing when they pressed Record. Only a reading from the
    // device consumes it — see publishDistance.
    this.zeroOnNextReading = this.zeroAtStartProperty.value;
    this.diagnosticsStartTimeMs = performance.now();

    // Streaming lets the device keep time, which removes the round-trip jitter
    // a poll cannot avoid. It needs a transport that can carry the stream;
    // anything else polls, which always works.
    const device = this.device;
    if (this.streamingEnabled && device?.startStreaming) {
      this.isStreaming = true;
      this.samplesSinceStreamStart = 0;
      this.armStreamWatchdog();
      device
        .startStreaming(this.pollIntervalMs, (echoTimeMicroseconds, sampleIndex) => {
          if (generation === this.samplingGeneration && this.isStreaming) {
            const time = this.timeline.streamedReadingTime(sampleIndex, performance.now());
            this.acceptReading(echoTimeMicroseconds, time);
          }
        })
        .catch((error: unknown) => {
          if (generation !== this.samplingGeneration) {
            return;
          }
          // A device that will not stream still answers single reads, so the
          // recording carries on polling rather than recording nothing at all.
          this.isStreaming = false;
          this.diagnosticsProperty.value = `streaming refused: ${error instanceof Error ? error.message : error}`;
          this.startPolling();
        });
      return;
    }

    this.startPolling();
  }

  /**
   * (Re)starts the stream's silence deadline.
   *
   * Silence is the one failure a stream cannot report, because there is no
   * round trip left to fail — a device can accept the start command and push
   * nothing, and a transport's read loop can give up mid-run without anyone
   * hearing of it. Without a deadline either would record a flat line and say
   * why nowhere. Silence before the first sample is answered by polling, since
   * a device that will not stream may still answer single reads; silence after
   * samples have arrived means the link was lost, and is treated exactly like a
   * poll that keeps failing, which ends the recording where the data stops.
   */
  private armStreamWatchdog(): void {
    if (this.streamWatchdogId !== null) {
      clearTimeout(this.streamWatchdogId);
    }
    const device = this.device;
    const timeoutMs = Math.max(STREAM_SILENCE_TIMEOUT_MS, STREAM_SILENCE_PERIODS * this.pollIntervalMs);
    // biome-ignore lint/plugin/no-native-timer: async host/hardware delay (not sim step)
    this.streamWatchdogId = setTimeout(() => {
      this.streamWatchdogId = null;
      if (!(this.samplingRequested && this.isStreaming) || device !== this.device) {
        return;
      }
      if (this.samplesSinceStreamStart === 0) {
        this.diagnosticsProperty.value = "stream silent; polling instead";
        this.isStreaming = false;
        device?.stopStreaming?.().catch(() => undefined);
        this.startPolling();
        return;
      }
      this.diagnosticsProperty.value = "stream stopped";
      this.fail(SensorError.NOT_RESPONDING);
    }, timeoutMs);
  }

  private startPolling(): void {
    if (this.pollTimerId !== null) {
      return;
    }
    const generation = this.samplingGeneration;
    this.poll(generation).catch(() => undefined);
    // biome-ignore lint/plugin/no-native-timer: async host/hardware delay (not sim step)
    this.pollTimerId = setInterval(() => {
      this.poll(generation).catch(() => undefined);
    }, this.pollIntervalMs);
  }

  public hasFreshReading(): boolean {
    return !this.timeline.isEmpty;
  }

  public stopSampling(): void {
    this.samplingRequested = false;
    this.samplingGeneration += 1;
    this.zeroOnNextReading = false;
    this.timeline.clear();
    if (this.streamWatchdogId !== null) {
      clearTimeout(this.streamWatchdogId);
      this.streamWatchdogId = null;
    }
    if (this.pollTimerId !== null) {
      clearInterval(this.pollTimerId);
      this.pollTimerId = null;
    }
    // `pendingRead` is left alone: a round trip still in flight clears it when it
    // settles, and until then the device would refuse a second read.
    this.isStreaming = false;
    // Asked for unconditionally, not just when this class believes it is
    // streaming. A streaming device keeps its own clock: if the stop is missed
    // it goes on ranging for as long as it has power, which is the one failure
    // here that outlives the recording. `stopStreaming` knows whether it is owed.
    this.device?.stopStreaming?.().catch(() => undefined);
  }

  /** One round trip to the device, remembered while it is in flight. */
  private async readOnce(device: TMotionSensorDevice): Promise<number> {
    const read = device.readEchoTime();
    this.pendingRead = read;
    try {
      return await read;
    } finally {
      if (this.pendingRead === read) {
        this.pendingRead = null;
      }
    }
  }

  /**
   * One reading. A tick is skipped while the previous round trip has not
   * returned: a short wait is bridged by interpolation, a long one is a gap.
   */
  private async poll(generation: number): Promise<void> {
    const device = this.device;
    if (this.pendingRead !== null || device === null || !device.isConnected) {
      return;
    }

    const requestTimeMs = performance.now();
    try {
      const echoTimeMicroseconds = await this.readOnce(device);
      if (generation !== this.samplingGeneration) {
        return;
      }
      // The echo was taken somewhere within the round trip. Its middle is never
      // wrong by more than half of it, and is exact when both ways take as long.
      this.acceptReading(echoTimeMicroseconds, (requestTimeMs + performance.now()) / 2);
    } catch (error) {
      if (generation !== this.samplingGeneration) {
        return;
      }
      this.consecutiveFailures += 1;
      if (this.diagnosticsEnabledProperty?.value === true) {
        // biome-ignore lint/suspicious/noConsole: Explicit hardware bring-up diagnostics.
        console.warn("[MotionSensor sensor] read failed", error, device.diagnosticText ?? "");
      }
      if (this.consecutiveFailures >= MAXIMUM_CONSECUTIVE_FAILURES) {
        this.diagnosticsProperty.value = error instanceof Error ? error.message : String(error);
        this.fail(SensorError.NOT_RESPONDING);
      }
    }
  }

  /**
   * One reading, however it arrived — polled round trip or pushed by the device.
   * @param timeMs - when it was taken, on the `performance.now()` clock
   */
  private acceptReading(echoTimeMicroseconds: number, timeMs: number): void {
    const metres = echoTimeToMetres(echoTimeMicroseconds);
    this.diagnosticsProperty.value = `${POSITION_MEASUREMENT}=${metres}`;

    if (this.diagnosticsEnabledProperty?.value === true) {
      const elapsedSeconds = (performance.now() - this.diagnosticsStartTimeMs) / 1000;
      // biome-ignore lint/suspicious/noConsole: Explicit hardware bring-up diagnostics.
      console.info(`[MotionSensor sensor +${toFixed(elapsedSeconds, 3)} s]`, {
        EchoTimeMicroseconds: echoTimeMicroseconds,
        Position: metres,
        ...(this.device?.diagnosticText ? { RawTransfer: this.device.diagnosticText } : {}),
      });
    }

    this.consecutiveFailures = 0;
    this.samplesSinceStreamStart += 1;
    if (this.isStreaming && this.samplingRequested) {
      this.armStreamWatchdog();
    }
    // A distance outside the range is an echo off something else, or none at
    // all. The sensor answered, but not with a position, so the last one is left
    // to age into a gap.
    if (!isEchoInRange(metres, this.rangeProperty.value)) {
      return;
    }
    this.lastRawDistanceM = metres;
    if (this.zeroOnNextReading) {
      this.zeroOnNextReading = false;
      this.zeroOffsetProperty.value = metres;
    }
    this.publishDistance(metres);
    this.timeline.add(timeMs, this.sensorPositionProperty.value);
  }

  /**
   * Takes where the student stands now as the new zero. Never rejects.
   *
   * Nothing is being read while idle, so this asks the device for a reading of
   * its own. Without one the offset is left alone and {@link zeroFailedProperty}
   * says so: zeroing on an old position would shift every later measurement.
   * Does nothing during a recording, where a new zero would put a step in the
   * trace.
   */
  public async zeroNow(): Promise<void> {
    const device = this.device;
    if (this.samplingRequested || this.usbProbeOnly || device === null) {
      return;
    }
    const generation = this.samplingGeneration;
    const isCurrent = () => generation === this.samplingGeneration && device === this.device;

    this.zeroFailedProperty.value = false;
    for (let attempt = 0; attempt < ZERO_NOW_ATTEMPTS; attempt++) {
      const metres = await this.readDistance(device, isCurrent);
      if (!isCurrent()) {
        return;
      }
      if (metres !== null) {
        this.lastRawDistanceM = metres;
        this.zeroOffsetProperty.value = metres;
        this.publishDistance(metres);
        return;
      }
    }
    this.zeroFailedProperty.value = true;
  }

  /** One distance within the range, in metres, or null when none came back. Never rejects. */
  private async readDistance(device: TMotionSensorDevice, isCurrent: () => boolean): Promise<number | null> {
    // A read left over from a recording that just ended has to settle first.
    while (this.pendingRead !== null) {
      await this.pendingRead.catch(() => undefined);
    }
    if (!(isCurrent() && device.isConnected)) {
      return null;
    }
    try {
      const metres = echoTimeToMetres(await this.readOnce(device));
      return isEchoInRange(metres, this.rangeProperty.value) ? metres : null;
    } catch {
      return null;
    }
  }

  /** Returns to raw distances from the sensor's own face. */
  public removeZeroOffset(): void {
    this.zeroFailedProperty.value = false;
    this.zeroOffsetProperty.value = 0;
  }

  /** Applies the student's adjustments to one accepted distance and publishes the result. */
  private publishDistance(metres: number): void {
    const adjusted = adjustReading(metres, {
      zeroOffsetM: this.zeroOffsetProperty.value,
      changeSign: this.changeSignProperty.value,
    });
    this.distanceProperty.value = metres;
    this.sensorPositionProperty.value = SENSOR_REPORTED_RANGE_M.constrainValue(adjusted);
    this.hasPositionProperty.value = true;
  }

  /**
   * No-op. Readings carry their own times; a recording ends when its screen is
   * left or the page is hidden.
   */
  public step(_dt: number): void {
    // intentionally empty
  }

  /** Returns to the pre-run state without dropping the connection. */
  public reset(): void {
    this.stopSampling();
    this.rangeProperty.reset();
    this.changeSignProperty.reset();
    this.zeroAtStartProperty.reset();
    this.zeroOffsetProperty.reset();
    this.clearReading();
  }

  public dispose(): void {
    this.stopSampling();
    // Fire-and-forget: dispose cannot await, and a failed teardown of a link
    // that is going away anyway has nothing useful to report.
    this.releaseDevice().catch(() => undefined);
    this.changeSignProperty.unlink(this.republishAdjusted);
    this.zeroOffsetProperty.unlink(this.republishAdjusted);
    this.sensorPositionProperty.dispose();
    this.distanceProperty.dispose();
    this.hasPositionProperty.dispose();
    this.zeroFailedProperty.dispose();
    this.rangeProperty.dispose();
    this.changeSignProperty.dispose();
    this.zeroAtStartProperty.dispose();
    this.zeroOffsetProperty.dispose();
    this.connectionStateProperty.dispose();
    this.errorProperty.dispose();
    this.deviceNameProperty.dispose();
    this.measurementListProperty.dispose();
    this.diagnosticsProperty.dispose();
    this.availableProperty.dispose();
  }
}

MotionSensorNamespace.register("SensorPositionSource", SensorPositionSource);
