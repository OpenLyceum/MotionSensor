/**
 * The sensor source's handling of a recording's edges, against a fake device.
 *
 * The transports themselves are tested on their own; these tests replace the
 * USB one with a device whose stream is driven by hand, which is the only way
 * to make a stream go quiet on cue.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConnectionState } from "../../../src/common/model/ConnectionState.js";
import { DeviceSelectionCancelled } from "../../../src/common/model/hardware/MotionSensorDevice.js";
import { SPEED_OF_SOUND_MPS } from "../../../src/common/model/hardware/PascoMotionProtocol.js";
import { MotionSensorModel } from "../../../src/common/model/MotionSensorModel.js";
import { PositionSourceType } from "../../../src/common/model/PositionSource.js";
import { RunState } from "../../../src/common/model/RunState.js";
import {
  SensorError,
  SensorPositionSource,
  type SensorPositionSourceOptions,
  SensorTransport,
} from "../../../src/common/model/SensorPositionSource.js";

/** The echo time the device would report for a target `metres` away. */
function metresToEchoTime(metres: number): number {
  return ((2 * metres) / SPEED_OF_SOUND_MPS) * 1_000_000;
}

// Hoisted with the mock below, which runs before this file's own top level.
const { FakeStreamingDevice } = vi.hoisted(() => {
  /** Enough of a PS-3219 to stream on command. */
  class FakeDevice {
    public static latest: FakeDevice | null = null;

    public isConnected = false;
    public readonly name = "Fake Motion Sensor";
    public onSample: ((echoTimeMicroseconds: number, sampleIndex: number) => void) | null = null;
    public readonly echoTimes: number[] = [];
    public disconnectCount = 0;
    public onUnexpectedDisconnect: () => void;
    /** Answers a read; replaced to delay or refuse it. */
    public answer: () => Promise<number> = () => {
      const next = this.echoTimes.shift();
      return next === undefined ? Promise.reject(new Error("no reading")) : Promise.resolve(next);
    };
    private samplesPushed = 0;
    /** Makes the next connect() reject with this. */
    public static connectError: Error | null = null;

    public constructor(onUnexpectedDisconnect: () => void) {
      this.onUnexpectedDisconnect = onUnexpectedDisconnect;
      FakeDevice.latest = this;
    }

    public connect(): Promise<void> {
      const error = FakeDevice.connectError;
      if (error !== null) {
        FakeDevice.connectError = null;
        return Promise.reject(error);
      }
      this.isConnected = true;
      return Promise.resolve();
    }

    public disconnect(): Promise<void> {
      this.disconnectCount += 1;
      this.isConnected = false;
      return Promise.resolve();
    }

    public readEchoTime(): Promise<number> {
      return this.answer();
    }

    public setRange(): Promise<void> {
      return Promise.resolve();
    }

    public setSamplePeriod(): Promise<void> {
      return Promise.resolve();
    }

    public startStreaming(
      _periodMs: number,
      onSample: (echoTimeMicroseconds: number, sampleIndex: number) => void,
    ): Promise<void> {
      this.onSample = onSample;
      this.samplesPushed = 0;
      return Promise.resolve();
    }

    public stopStreaming(): Promise<void> {
      this.onSample = null;
      return Promise.resolve();
    }

    /** Pushes one sample at `metres`, as the device would on its own clock. */
    public push(metres: number): void {
      this.onSample?.(metresToEchoTime(metres), this.samplesPushed);
      this.samplesPushed += 1;
    }
  }

  return { FakeStreamingDevice: FakeDevice };
});

type FakeStreamingDevice = InstanceType<typeof FakeStreamingDevice>;

vi.mock("../../../src/common/model/hardware/UsbMotionSensor.js", () => ({
  UsbMotionSensor: FakeStreamingDevice,
}));

async function connectedSource(
  options?: SensorPositionSourceOptions,
): Promise<{ source: SensorPositionSource; device: FakeStreamingDevice }> {
  const source = new SensorPositionSource(options);
  await source.connect(SensorTransport.USB);
  const device = FakeStreamingDevice.latest;
  if (device === null) {
    throw new Error("no device constructed");
  }
  return { source, device };
}

describe("SensorPositionSource", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    FakeStreamingDevice.latest = null;
  });

  describe("a stream that goes quiet", () => {
    it("ends sampling once samples stop arriving mid-recording", async () => {
      const { source, device } = await connectedSource();
      source.startSampling();
      for (let i = 0; i < 20; i++) {
        device.push(1);
        vi.advanceTimersByTime(40);
      }
      expect(source.isAvailableProperty.value).toBe(true);

      vi.advanceTimersByTime(2000);

      expect(source.isAvailableProperty.value).toBe(false);
      expect(source.connectionStateProperty.value).toBe(ConnectionState.ERROR);
      expect(device.onSample).toBeNull();
      source.dispose();
    });

    it("does not end a stream that keeps arriving, however long it runs", async () => {
      const { source, device } = await connectedSource();
      source.startSampling();
      for (let i = 0; i < 200; i++) {
        device.push(1);
        vi.advanceTimersByTime(40);
      }
      expect(source.isAvailableProperty.value).toBe(true);
      source.dispose();
    });

    it("falls back to polling when the stream never starts", async () => {
      const { source, device } = await connectedSource();
      device.echoTimes.push(metresToEchoTime(1.5));
      source.startSampling();

      await vi.advanceTimersByTimeAsync(1000);

      expect(source.isAvailableProperty.value).toBe(true);
      expect(source.positionProperty.value).toBeCloseTo(1.5, 3);
      source.dispose();
    });

    it("is not armed once sampling has stopped", async () => {
      const { source, device } = await connectedSource();
      source.startSampling();
      device.push(1);
      source.stopSampling();

      vi.advanceTimersByTime(5000);

      expect(source.isAvailableProperty.value).toBe(true);
      source.dispose();
    });
  });

  describe("a probed device", () => {
    it("is connected but not offered for recording, which it could never feed", async () => {
      const source = new SensorPositionSource({ usbProbeOnly: true });
      await source.connect(SensorTransport.USB);
      expect(source.connectionStateProperty.value).toBe(ConnectionState.CONNECTED);
      expect(source.isAvailableProperty.value).toBe(false);
      source.dispose();
    });
  });

  describe("zero at start", () => {
    it("zeroes on the run's first reading, not on a republished stale one", async () => {
      const { source, device } = await connectedSource();
      source.startSampling();
      device.push(1.8); // where the previous run ended
      source.stopSampling();

      source.zeroAtStartProperty.value = true;
      source.startSampling();
      // An adjustment while the new run waits for its first reading republishes
      // the stale 1.8 m; it must not be taken as this run's zero.
      source.changeSignProperty.value = true;
      expect(source.zeroOffsetProperty.value).toBe(0);
      expect(source.hasFreshReading()).toBe(false);

      device.push(0.6);

      expect(source.zeroOffsetProperty.value).toBeCloseTo(0.6, 3);
      expect(source.positionProperty.value).toBeCloseTo(0, 3);
      expect(source.hasFreshReading()).toBe(true);
      source.dispose();
    });
  });

  describe("a recording of a student who is lost", () => {
    /** Runs the model beside a stream, one 40 ms reading at a time. */
    async function record(model: MotionSensorModel, device: FakeStreamingDevice, distances: number[]): Promise<void> {
      for (const metres of distances) {
        device.push(metres);
        model.step(0.04);
        await vi.advanceTimersByTimeAsync(40);
      }
    }

    it("has a gap while no echo comes back, and goes on when one does", async () => {
      const { source, device } = await connectedSource();
      const model = new MotionSensorModel({ sourceType: PositionSourceType.MOTION_SENSOR, source: source });
      model.startRecording();
      await record(model, device, new Array(50).fill(1));
      await record(model, device, new Array(50).fill(0)); // answers, but no echo
      expect(model.readingsLostProperty.value).toBe(true);
      expect(source.connectionStateProperty.value).toBe(ConnectionState.CONNECTED);
      await record(model, device, new Array(50).fill(2));
      expect(model.readingsLostProperty.value).toBe(false);
      model.stopRecording();

      const samples = model.getPositionSamples();
      const at = (time: number) => samples.find((sample) => Math.abs(sample.time - time) < 1e-9)?.value;
      expect(at(1.9)).toBeCloseTo(1, 6);
      expect(at(2.5)).toBeNull();
      expect(at(3.5)).toBeNull();
      expect(at(5)).toBeCloseTo(2, 6);
      // Nothing between the two places was invented.
      expect(samples.every(({ value }) => value === null || value < 1.001 || value > 1.999)).toBe(true);
      model.dispose();
    });

    it("ends when the sensor stops answering polls, with nothing recorded meanwhile", async () => {
      const { source, device } = await connectedSource({ streamingEnabled: false });
      const model = new MotionSensorModel({ sourceType: PositionSourceType.MOTION_SENSOR, source: source });
      device.answer = () => Promise.resolve(metresToEchoTime(1));
      model.startRecording();
      const run = async (seconds: number) => {
        for (let i = 0; i < seconds / 0.02; i++) {
          await vi.advanceTimersByTimeAsync(20);
          model.step(0.02);
        }
      };
      await run(2);
      device.answer = () => new Promise((_resolve, reject) => setTimeout(() => reject(new Error("timed out")), 500));
      await run(8);
      expect(model.runStateProperty.value).toBe(RunState.STOPPED);
      expect(source.errorProperty.value).toBe(SensorError.NOT_RESPONDING);
      const lastMeasured = Math.max(...model.getPositionSamples().map((s) => (s.value === null ? 0 : s.time)));
      expect(lastMeasured).toBeLessThan(2.05);
      model.dispose();
    });
  });

  describe("readings that arrive unevenly", () => {
    /** A steady 0.8 m/s walk seen through round trips of 20 to 70 ms; returns the velocities recorded. */
    async function velocitiesOfSteadyWalk(sampleRate: number): Promise<number[]> {
      const { source, device } = await connectedSource({ streamingEnabled: false });
      const model = new MotionSensorModel({ sourceType: PositionSourceType.MOTION_SENSOR, source: source });
      const origin = performance.now();
      let seed = 1;
      device.answer = () => {
        seed = (seed * 16807) % 2147483647;
        const delay = 20 + (50 * seed) / 2147483647;
        const echoTime = metresToEchoTime(0.3 + (0.8 * (performance.now() + delay / 2 - origin)) / 1000);
        return new Promise((resolve) => setTimeout(() => resolve(echoTime), delay));
      };
      model.sampleRateProperty.value = sampleRate;
      model.startRecording();
      for (let i = 0; i < 400; i++) {
        await vi.advanceTimersByTimeAsync(10);
        model.step(0.01);
      }
      const velocities = model.getVelocitySeries().filter((value) => value !== null);
      model.dispose();
      return velocities;
    }

    it.each([5, 10, 20, 50])("give a steady walk a steady velocity at %i Hz", async (sampleRate) => {
      const velocities = await velocitiesOfSteadyWalk(sampleRate);
      expect(velocities.length).toBeGreaterThan(10);
      for (const velocity of velocities) {
        expect(Math.abs(velocity - 0.8)).toBeLessThan(0.05);
      }
    });
  });

  describe("recovering from an error", () => {
    it("closes the failed device, so a dismissed picker leaves nothing connected", async () => {
      const { source, device } = await connectedSource();
      source.startSampling();
      device.push(1);
      await vi.advanceTimersByTimeAsync(2000);
      expect(source.errorProperty.value).toBe(SensorError.NOT_RESPONDING);
      expect(device.disconnectCount).toBe(1);
      expect(source.hasPositionProperty.value).toBe(false);

      FakeStreamingDevice.connectError = new DeviceSelectionCancelled();
      await source.connect(SensorTransport.USB);
      expect(source.connectionStateProperty.value).toBe(ConnectionState.DISCONNECTED);
      expect(source.errorProperty.value).toBeNull();
      source.dispose();
    });

    it("ignores a disconnect reported by a device it has let go of", async () => {
      const { source, device: first } = await connectedSource();
      first.onUnexpectedDisconnect();
      expect(source.errorProperty.value).toBe(SensorError.DISCONNECTED);
      await source.connect(SensorTransport.USB);
      first.onUnexpectedDisconnect();
      expect(source.connectionStateProperty.value).toBe(ConnectionState.CONNECTED);
      source.dispose();
    });

    it("reports a failed connection as a kind, with the browser's words in diagnostics", async () => {
      const source = new SensorPositionSource();
      FakeStreamingDevice.connectError = new Error("GATT operation failed");
      await source.connect(SensorTransport.USB);
      expect(source.errorProperty.value).toBe(SensorError.CONNECT_FAILED);
      expect(source.diagnosticsProperty.value).toBe("GATT operation failed");
      source.dispose();
    });

    it("starts a new run cleanly while an old read is still pending", async () => {
      const { source, device } = await connectedSource({ streamingEnabled: false });
      let reading = false;
      // Refuses a second read, as the real clients do.
      const readSlowly = (outcome: () => Promise<number>, delay: number) => () => {
        if (reading) {
          return Promise.reject(new Error("A motion-sensor read is already in progress"));
        }
        reading = true;
        return new Promise<number>((resolve) => setTimeout(resolve, delay)).then(() => {
          reading = false;
          return outcome();
        });
      };
      device.answer = readSlowly(() => Promise.reject(new Error("timed out")), 500);
      source.startSampling();
      await vi.advanceTimersByTimeAsync(20);
      source.stopSampling();
      device.answer = readSlowly(() => Promise.resolve(metresToEchoTime(1)), 5);
      source.startSampling();
      await vi.advanceTimersByTimeAsync(1000);
      expect(source.connectionStateProperty.value).toBe(ConnectionState.CONNECTED);
      expect(source.hasFreshReading()).toBe(true);
      source.dispose();
    });
  });

  describe("zero now", () => {
    it("changes nothing and says so when there is no fresh reading", async () => {
      const { source, device } = await connectedSource();
      source.startSampling();
      device.push(1); // the previous run's position
      source.stopSampling();

      await source.zeroNow();
      expect(source.zeroOffsetProperty.value).toBe(0);
      expect(source.zeroFailedProperty.value).toBe(true);

      device.echoTimes.push(0, metresToEchoTime(1.5)); // one missed echo is not a failure
      await source.zeroNow();
      expect(source.zeroOffsetProperty.value).toBeCloseTo(1.5, 6);
      expect(source.zeroFailedProperty.value).toBe(false);
      expect(source.positionProperty.value).toBeCloseTo(0, 6);
      source.dispose();
    });
  });

  it("knows where the student stands whatever the reading is made to say", async () => {
    const { source, device } = await connectedSource();
    expect(source.hasPositionProperty.value).toBe(false);
    source.changeSignProperty.value = true;
    device.echoTimes.push(metresToEchoTime(1.2));
    await source.zeroNow();
    source.startSampling();
    device.push(1);
    expect(source.hasPositionProperty.value).toBe(true);
    expect(source.distanceProperty.value).toBeCloseTo(1, 6);
    expect(source.positionProperty.value).toBeCloseTo(0.2, 6);
    source.dispose();
  });
});
