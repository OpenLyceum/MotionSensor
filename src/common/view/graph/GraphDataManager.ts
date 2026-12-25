import { GRAPH_DATA_MANAGER_SETTINGS } from "../../../MotionSensorConstants.js";
/**
 * GraphDataManager.ts
 *
 * The data behind {@link ConfigurableGraph}: a bounded ring of points, the
 * auto-scaling of both axis ranges to fit them, tick spacing, and the fading
 * trail drawn over the most recent few. Split out so the graph node itself is
 * about layout and interaction rather than bookkeeping.
 *
 * Ported alongside ConfigurableGraph; colors and namespace remapped.
 */

import type { ChartTransform, GridLineSet, LinePlot, TickLabelSet, TickMarkSet } from "scenerystack/bamboo";
import { Bounds2, Range, Vector2 } from "scenerystack/dot";
import { Circle, type Node } from "scenerystack/scenery";
import MotionSensorColors from "../../../MotionSensorColors.js";
import MotionSensorNamespace from "../../../MotionSensorNamespace.js";
import type { AxisScaling } from "./PlottableProperty.js";

// Trail dot appearance: the oldest dot in the trail is small and faint, the
// newest large and nearly opaque, so the trail reads as a direction of travel.
const TRAIL_MIN_RADIUS: number = GRAPH_DATA_MANAGER_SETTINGS.TRAIL_MIN_RADIUS;
const TRAIL_MAX_RADIUS: number = GRAPH_DATA_MANAGER_SETTINGS.TRAIL_MAX_RADIUS;
const TRAIL_MIN_OPACITY: number = GRAPH_DATA_MANAGER_SETTINGS.TRAIL_MIN_OPACITY;
const TRAIL_MAX_OPACITY: number = GRAPH_DATA_MANAGER_SETTINGS.TRAIL_MAX_OPACITY;

/** Used for a quantity that does not say how its axis should behave. */
const DEFAULT_AXIS_SCALING: AxisScaling = {
  defaultRange: new Range(GRAPH_DATA_MANAGER_SETTINGS.DEFAULT_RANGE_MIN, GRAPH_DATA_MANAGER_SETTINGS.DEFAULT_RANGE_MAX),
  minimumSpan: GRAPH_DATA_MANAGER_SETTINGS.DEFAULT_MINIMUM_SPAN,
};

/** Room left beyond the data on each side, as a fraction of its span. */
const AXIS_PADDING: number = GRAPH_DATA_MANAGER_SETTINGS.AXIS_PADDING;

/** The range that shows `min` to `max` with some room around it. */
function fitRange(min: number, max: number, scaling: AxisScaling): Range {
  const span = max - min;
  const padding = Math.max(span * AXIS_PADDING, (scaling.minimumSpan - span) / 2);
  const lower = min - padding;
  const upper = max + padding;
  if (scaling.minimum === undefined || min < scaling.minimum || lower >= scaling.minimum) {
    return new Range(lower, upper);
  }
  return new Range(scaling.minimum, Math.max(max + span * AXIS_PADDING, scaling.minimum + scaling.minimumSpan));
}

/**
 * Configuration for grid lines, tick marks, and tick labels
 */
export interface GridVisualizationConfig {
  verticalGridLineSet: GridLineSet;
  horizontalGridLineSet: GridLineSet;
  xTickMarkSet: TickMarkSet;
  yTickMarkSet: TickMarkSet;
  xTickLabelSet: TickLabelSet;
  yTickLabelSet: TickLabelSet;
}

export class GraphDataManager {
  /** The plotted points in order, with a null wherever the line is broken. Shared with the line plot. */
  private readonly dataPoints: (Vector2 | null)[] = [];
  /** Extent of the plotted points. */
  private dataBounds = Bounds2.NOTHING.copy();
  private xScaling = DEFAULT_AXIS_SCALING;
  private yScaling = DEFAULT_AXIS_SCALING;
  private readonly maxDataPoints: number;
  private readonly chartTransform: ChartTransform;
  private readonly linePlot: LinePlot;
  private readonly trailNode: Node;
  private readonly trailLength: number = 5;
  /**
   * The trail dots, built once and thereafter only moved, resized and hidden.
   * {@link updateTrail} runs every frame the graph is visible, so it must not
   * allocate — same reason {@link CapacitorNode} pre-builds its charge symbols.
   */
  private readonly trailDots: Circle[] = [];
  private isManuallyZoomed: boolean = false;

  // Grid and tick components
  private readonly verticalGridLineSet: GridLineSet;
  private readonly horizontalGridLineSet: GridLineSet;
  private readonly xTickMarkSet: TickMarkSet;
  private readonly yTickMarkSet: TickMarkSet;
  private readonly xTickLabelSet: TickLabelSet;
  private readonly yTickLabelSet: TickLabelSet;

  public constructor(
    chartTransform: ChartTransform,
    linePlot: LinePlot,
    trailNode: Node,
    maxDataPoints: number,
    gridConfig: GridVisualizationConfig,
  ) {
    this.chartTransform = chartTransform;
    this.linePlot = linePlot;
    this.linePlot.setDataSet(this.dataPoints);
    this.trailNode = trailNode;
    this.maxDataPoints = maxDataPoints;
    this.verticalGridLineSet = gridConfig.verticalGridLineSet;
    this.horizontalGridLineSet = gridConfig.horizontalGridLineSet;
    this.xTickMarkSet = gridConfig.xTickMarkSet;
    this.yTickMarkSet = gridConfig.yTickMarkSet;
    this.xTickLabelSet = gridConfig.xTickLabelSet;
    this.yTickLabelSet = gridConfig.yTickLabelSet;

    for (let i = 0; i < this.trailLength; i++) {
      const dot = new Circle(TRAIL_MAX_RADIUS, {
        fill: MotionSensorColors.traceColorProperty,
        visible: false,
      });
      this.trailDots.push(dot);
      this.trailNode.addChild(dot);
    }
  }

  /** Chooses how each axis scales. Takes effect at the next clear or rescale. */
  public setAxisScaling(xScaling?: AxisScaling, yScaling?: AxisScaling): void {
    this.xScaling = xScaling ?? DEFAULT_AXIS_SCALING;
    this.yScaling = yScaling ?? DEFAULT_AXIS_SCALING;
  }

  /**
   * Add a new data point to the graph. A null coordinate breaks the line there.
   */
  public addDataPoint(xValue: number | null, yValue: number | null): void {
    this.addDataPoints([{ x: xValue, y: yValue }]);
  }

  /**
   * Add several data points and redraw once. Drawing costs time in proportion to
   * the points already there, so a whole recording must not be added one by one.
   */
  public addDataPoints(points: readonly { readonly x: number | null; readonly y: number | null }[]): void {
    if (points.length === 0) {
      return;
    }

    for (const { x, y } of points) {
      if (x !== null && y !== null && Number.isFinite(x) && Number.isFinite(y)) {
        const point = new Vector2(x, y);
        this.dataPoints.push(point);
        this.dataBounds.addPoint(point);
      } else {
        this.dataPoints.push(null);
      }
    }

    // Remove oldest points if we exceed max
    const excess = this.dataPoints.length - this.maxDataPoints;
    if (excess > 0) {
      this.dataPoints.splice(0, excess);
      this.dataBounds = Bounds2.NOTHING.copy();
      for (const point of this.dataPoints) {
        if (point !== null) {
          this.dataBounds.addPoint(point);
        }
      }
    }

    // Auto-scale the axes if we have data and user hasn't manually zoomed. The
    // line redraws itself when a range changes, so it is only asked to when none did.
    const xRange = this.chartTransform.modelXRange;
    const yRange = this.chartTransform.modelYRange;
    if (this.dataPoints.length > 1 && !this.isManuallyZoomed) {
      this.updateAxisRanges();
    } else {
      this.updateTrail();
    }
    if (this.chartTransform.modelXRange === xRange && this.chartTransform.modelYRange === yRange) {
      this.linePlot.update();
    }
  }

  /**
   * Clear all data points
   */
  public clearData(): void {
    this.dataPoints.length = 0;
    this.dataBounds = Bounds2.NOTHING.copy();
    this.linePlot.update();

    // Reset to default ranges
    const xRange = this.xScaling.defaultRange;
    const yRange = this.yScaling.defaultRange;
    this.chartTransform.setModelXRange(xRange);
    this.chartTransform.setModelYRange(yRange);

    // Reset tick spacing
    this.updateTickSpacing(xRange, yRange);

    // Clear trail (the dots are pooled — hide them, do not discard them)
    for (const dot of this.trailDots) {
      dot.visible = false;
    }

    // Reset zoom state
    this.isManuallyZoomed = false;
  }

  /**
   * Update axis ranges to fit all data with some padding, or back to the defaults while
   * there is no data to fit.
   */
  public updateAxisRanges(): void {
    const bounds = this.dataBounds;
    const hasData = !bounds.isEmpty();
    const xRange = hasData ? fitRange(bounds.minX, bounds.maxX, this.xScaling) : this.xScaling.defaultRange;
    const yRange = hasData ? fitRange(bounds.minY, bounds.maxY, this.yScaling) : this.yScaling.defaultRange;

    this.chartTransform.setModelXRange(xRange);
    this.chartTransform.setModelYRange(yRange);

    // Update tick spacing for better readability
    this.updateTickSpacing(xRange, yRange);

    // The dots are placed with the ranges, so they move whenever these do.
    this.updateTrail();
  }

  /**
   * Update tick spacing based on the range
   */
  public updateTickSpacing(xRange: Range, yRange: Range): void {
    // Calculate appropriate tick spacing (aim for ~5 ticks to avoid clutter)
    const xSpacing = GraphDataManager.calculateTickSpacing(xRange.getLength());
    const ySpacing = GraphDataManager.calculateTickSpacing(yRange.getLength());

    this.verticalGridLineSet.setSpacing(ySpacing);
    this.horizontalGridLineSet.setSpacing(xSpacing);
    this.xTickMarkSet.setSpacing(xSpacing);
    this.yTickMarkSet.setSpacing(ySpacing);
    this.xTickLabelSet.setSpacing(xSpacing);
    this.yTickLabelSet.setSpacing(ySpacing);
  }

  /**
   * Calculate appropriate tick spacing for a given range.
   * This is a static utility method that doesn't depend on instance state.
   */
  public static calculateTickSpacing(rangeLength: number): number {
    // Handle edge cases
    if (!Number.isFinite(rangeLength) || rangeLength <= 0) {
      return 1;
    }

    // Target ~5-6 ticks to avoid too many grid lines
    const targetTicks = 5;
    const roughSpacing = rangeLength / targetTicks;

    // Handle very small spacings
    if (roughSpacing < 1e-10) {
      return 1e-10;
    }

    // Round to a nice number (1, 2, 5, 10, 20, 50, etc.)
    const magnitude = 10 ** Math.floor(Math.log10(roughSpacing));
    const residual = roughSpacing / magnitude;

    let spacing: number;
    if (residual <= 1.5) {
      spacing = magnitude;
    } else if (residual <= 3.5) {
      spacing = 2 * magnitude;
    } else if (residual <= 7.5) {
      spacing = 5 * magnitude;
    } else {
      spacing = 10 * magnitude;
    }

    // Ensure minimum spacing to prevent too many ticks
    return Math.max(spacing, rangeLength / 20);
  }

  /**
   * Update the trail visualization showing the most recent points.
   *
   * Called once per frame while the graph is visible (and again on every zoom,
   * pan and resize), so it reuses the pooled dots rather than rebuilding them:
   * unused ones are simply hidden.
   */
  public updateTrail(): void {
    // Get the last N points (up to trailLength)
    const numTrailPoints = Math.min(this.trailLength, this.dataPoints.length);

    // Start from the most recent points
    const startIndex = this.dataPoints.length - numTrailPoints;

    this.trailDots.forEach((dot, i) => {
      const point = i < numTrailPoints ? this.dataPoints[startIndex + i] : undefined;
      if (!point) {
        dot.visible = false;
        return;
      }

      // Age of this point within the trail: 0 is the oldest, 1 the newest.
      const fraction = i / (numTrailPoints - 1 || 1);

      // Size and opacity increase with recency
      // Oldest point: small and transparent
      // Newest point: large and opaque
      dot.radius = TRAIL_MIN_RADIUS + (TRAIL_MAX_RADIUS - TRAIL_MIN_RADIUS) * fraction;
      dot.opacity = TRAIL_MIN_OPACITY + (TRAIL_MAX_OPACITY - TRAIL_MIN_OPACITY) * fraction;

      // Transform model coordinates to view coordinates
      dot.center = this.chartTransform.modelToViewPosition(point);
      dot.visible = true;
    });
  }

  /**
   * Set the manually zoomed flag (called by interaction handlers)
   */
  public setManuallyZoomed(value: boolean): void {
    this.isManuallyZoomed = value;
  }

  /**
   * Get the manually zoomed state
   */
  public isManualZoom(): boolean {
    return this.isManuallyZoomed;
  }

  /**
   * Get the number of data points
   */
  public getDataPointCount(): number {
    return this.dataPoints.length;
  }
}

// Register with namespace for debugging accessibility
MotionSensorNamespace.register("GraphDataManager", GraphDataManager);
