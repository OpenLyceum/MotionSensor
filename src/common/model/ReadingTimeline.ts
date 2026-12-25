/**
 * ReadingTimeline.ts
 *
 * The sensor's readings during one run, each with the time it was taken, and the
 * position at any time in between.
 *
 * Readings reach the page unevenly: a Bluetooth round trip takes some
 * tens of milliseconds, never quite the same. Labelling each sample with the latest reading would turn
 * that unevenness into velocity the student never had, so a sample is placed on
 * the straight line between the readings on either side of it. The price is that
 * a sample waits for the next reading, a few hundredths of a second.
 */

import { READING_TIMELINE_SETTINGS } from "../../MotionSensorConstants.js";

type Reading = {
  /** When it was taken, in milliseconds on the `performance.now()` clock. */
  readonly timeMs: number;
  readonly position: number;
};

/** Reading times and sample times come from different arithmetic; this much apart is the same instant. */
const SAME_INSTANT_MS = 1e-6;

export class ReadingTimeline {
  private readonly periodMs: number;
  private readonly maximumBridgeMs: number;

  /** Readings still needed, oldest first. */
  private readings: Reading[] = [];

  /** When the run's first reading was taken: t = 0. */
  private startTimeMs = 0;

  /** Estimated arrival time of the stream's sample number 0, or null before one arrives. */
  private streamOriginMs: number | null = null;

  /** @param periodMs - time asked for between readings */
  public constructor(periodMs: number) {
    this.periodMs = periodMs;
    this.maximumBridgeMs = Math.max(
      READING_TIMELINE_SETTINGS.MAXIMUM_BRIDGE_MS,
      READING_TIMELINE_SETTINGS.MAXIMUM_BRIDGE_PERIODS * periodMs,
    );
  }

  public get isEmpty(): boolean {
    return this.readings.length === 0;
  }

  public clear(): void {
    this.readings = [];
    this.streamOriginMs = null;
  }

  public add(timeMs: number, position: number): void {
    const last = this.readings[this.readings.length - 1];
    if (last === undefined) {
      this.startTimeMs = timeMs;
    } else if (timeMs <= last.timeMs) {
      return;
    }
    this.readings.push({ timeMs: timeMs, position: position });
  }

  /**
   * When a streamed sample was taken. The device takes samples at even intervals
   * on its own clock, so its count is a better guide than the uneven arrivals,
   * which only steer the estimate.
   */
  public streamedReadingTime(sampleIndex: number, arrivalTimeMs: number): number {
    const offsetMs = sampleIndex * this.periodMs;
    const errorMs = this.streamOriginMs === null ? 0 : arrivalTimeMs - offsetMs - this.streamOriginMs;
    if (this.streamOriginMs === null || Math.abs(errorMs) > READING_TIMELINE_SETTINGS.STREAM_CLOCK_TOLERANCE_MS) {
      this.streamOriginMs = arrivalTimeMs - offsetMs;
    } else {
      this.streamOriginMs += READING_TIMELINE_SETTINGS.STREAM_CLOCK_GAIN * errorMs;
    }
    return this.streamOriginMs + offsetMs;
  }

  /**
   * The position `time` seconds after the first reading: null in a gap,
   * undefined while the next reading may still settle it. Times must increase
   * from call to call, because readings older than `time` are dropped.
   */
  public getPositionAt(time: number): number | null | undefined {
    const timeMs = this.startTimeMs + time * 1000;
    let next = this.readings[1];
    while (next !== undefined && next.timeMs <= timeMs + SAME_INSTANT_MS) {
      this.readings.shift();
      next = this.readings[1];
    }

    const previous = this.readings[0];
    if (previous === undefined) {
      return undefined;
    }
    if (timeMs - previous.timeMs <= SAME_INSTANT_MS) {
      return previous.position;
    }
    if (next === undefined) {
      const nowMs = performance.now();
      return timeMs <= nowMs && nowMs - previous.timeMs > this.maximumBridgeMs ? null : undefined;
    }
    const spanMs = next.timeMs - previous.timeMs;
    if (spanMs > this.maximumBridgeMs) {
      return null;
    }
    return previous.position + ((next.position - previous.position) * (timeMs - previous.timeMs)) / spanMs;
  }
}
