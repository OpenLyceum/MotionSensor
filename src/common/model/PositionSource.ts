/**
 * PositionSource.ts
 *
 * The seam that lets the Simulation screen and the Motion Sensor screen run the
 * same model, the same chart, and the same scorer. A source answers one
 * question — where was the walker at a given time, in metres from the sensor —
 * and the model asks it for each sample time in turn.
 *
 * ── Why "latest value", not a running total ───────────────────────────────────
 * RadioactivityAndStatistics solves the same problem with a monotonically
 * increasing count, so that a mismatch between the sim's clock and the device's
 * clock cannot lose events. That trick is specific to *counting*: totals can be
 * differenced over any interval. Position is a continuous signal that is sampled,
 * not accumulated, so the contract here is deliberately different: the source
 * keeps the run's time, because only it knows when its readings were taken, and
 * says so when it has no reading for a time instead of repeating an old one.
 */

import type { TReadOnlyProperty } from "scenerystack/axon";
import MotionSensorNamespace from "../../MotionSensorNamespace.js";

export const PositionSourceType = {
  /** Driven by mouse, touch, or keyboard on the walker. */
  POINTER: "pointer",
  /** Driven by a PASCO Wireless Motion Sensor over Web Bluetooth. */
  MOTION_SENSOR: "motionSensor",
} as const;

export type PositionSourceTypeValue = (typeof PositionSourceType)[keyof typeof PositionSourceType];

export type TPositionSource = {
  readonly sourceType: PositionSourceTypeValue;

  /** Most recent reading, in metres from the sensor, however old. For display. */
  readonly positionProperty: TReadOnlyProperty<number>;

  /**
   * Whether {@link positionProperty} holds a real reading yet. Always true for
   * the pointer; false on the sensor screen until the first echo comes back.
   */
  readonly hasPositionProperty: TReadOnlyProperty<boolean>;

  /**
   * Whether the source can currently supply readings. The pointer source is
   * always available; the sensor source is available only while connected.
   * A run cannot start unless this is true.
   */
  readonly isAvailableProperty: TReadOnlyProperty<boolean>;

  /** Begins acquiring live positions for a run. Pointer sources need no setup. */
  startSampling(): void;

  /** Stops acquiring positions, leaving the most recent value displayed. */
  stopSampling(): void;

  /**
   * Whether {@link positionProperty} holds a reading taken since the last
   * {@link startSampling}. A recording's t = 0 waits for this: a hardware
   * source is silent between runs, so its last value is wherever the student
   * stood when the previous run ended. The pointer source is always current.
   */
  hasFreshReading(): boolean;

  /**
   * Where the walker was `time` seconds after the run's first reading.
   * Times must be asked for in increasing order, since older readings are let go.
   * @returns the position in metres; null when no reading covers that time; or
   *   undefined when it is too soon to say, in which case ask again later
   */
  getPositionAt(time: number): number | null | undefined;

  /**
   * Advances a source that runs on the sim's clock. Hardware sources ignore it
   * because their readings carry their own times.
   */
  step(dt: number): void;

  reset(): void;
  dispose(): void;
};

MotionSensorNamespace.register("PositionSourceType", PositionSourceType);
