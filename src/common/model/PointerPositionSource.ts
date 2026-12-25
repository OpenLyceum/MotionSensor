/**
 * PointerPositionSource.ts
 *
 * The Simulation screen's source: the walker's position, written directly by
 * whatever is dragging it (mouse, touch, or keyboard).
 *
 * There is no physics here on purpose. The student *is* the motion — the point
 * of the exercise is that their own hand movement produces the graph, exactly
 * as their own walking does on the sensor screen.
 */

import { BooleanProperty, NumberProperty, type TReadOnlyProperty } from "scenerystack/axon";
import { MOTION_SENSOR_MODEL_SETTINGS, POSITION_RANGE_M } from "../../MotionSensorConstants.js";
import MotionSensorNamespace from "../../MotionSensorNamespace.js";
import { PositionSourceType, type PositionSourceTypeValue, type TPositionSource } from "./PositionSource.js";

/** Where the walker starts, in metres — a comfortable distance from the sensor. */
const INITIAL_POSITION_M = 1;

export class PointerPositionSource implements TPositionSource {
  public readonly sourceType: PositionSourceTypeValue = PositionSourceType.POINTER;

  /** Writable within the model layer; exposed read-only through the contract. */
  public readonly walkerPositionProperty: NumberProperty;

  private readonly availableProperty: BooleanProperty;

  /** Always true: the walker is somewhere from the start. */
  public readonly hasPositionProperty: BooleanProperty;

  /** Seconds since startSampling, on the sim's clock. */
  private elapsedTime = 0;

  /** Whether the last step was too long to know how the walker moved during it. */
  private hasStalled = false;

  public constructor() {
    this.walkerPositionProperty = new NumberProperty(INITIAL_POSITION_M, {
      range: POSITION_RANGE_M,
      units: "m",
    });
    // A pointer is always there; the property exists so both sources satisfy
    // the same contract and the view never branches on source type to decide
    // whether a run may start.
    this.availableProperty = new BooleanProperty(true);
    this.hasPositionProperty = new BooleanProperty(true);
  }

  public get positionProperty(): TReadOnlyProperty<number> {
    return this.walkerPositionProperty;
  }

  public get isAvailableProperty(): TReadOnlyProperty<boolean> {
    return this.availableProperty;
  }

  public startSampling(): void {
    // Pointer position is already updated directly by input listeners; only the
    // run's clock has to start.
    this.elapsedTime = 0;
    this.hasStalled = false;
  }

  public stopSampling(): void {
    // Pointer position requires no acquisition to stop.
  }

  /** Always: the walker is wherever the pointer last put it, right now. */
  public hasFreshReading(): boolean {
    return true;
  }

  /**
   * The walker is where the pointer last put it. During a stall nobody saw where
   * it went, so those times have no position instead of a flat line.
   */
  public getPositionAt(time: number): number | null | undefined {
    if (time > this.elapsedTime + MOTION_SENSOR_MODEL_SETTINGS.TIME_EPSILON_S) {
      return undefined;
    }
    return this.hasStalled ? null : this.walkerPositionProperty.value;
  }

  /** Advances the run's clock. The walker itself moves only when the student moves it. */
  public step(dt: number): void {
    this.elapsedTime += dt;
    this.hasStalled = dt > MOTION_SENSOR_MODEL_SETTINGS.MAXIMUM_DT_S;
  }

  public reset(): void {
    this.walkerPositionProperty.reset();
  }

  public dispose(): void {
    this.walkerPositionProperty.dispose();
    this.availableProperty.dispose();
    this.hasPositionProperty.dispose();
  }
}

MotionSensorNamespace.register("PointerPositionSource", PointerPositionSource);
