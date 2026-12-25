/** What the graph shows for a recording: scaling, gaps, redrawing, labels and reset. */

import { Property, StringProperty } from "scenerystack/axon";
import { ChartTransform, GridLineSet, LinePlot, TickLabelSet, TickMarkSet } from "scenerystack/bamboo";
import { Range } from "scenerystack/dot";
import { Orientation } from "scenerystack/phet-core";
import { Node, Text } from "scenerystack/scenery";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConfigurableGraph } from "../../../../src/common/view/graph/ConfigurableGraph.js";
import { GraphDataManager } from "../../../../src/common/view/graph/GraphDataManager.js";
import type { PlottableProperty } from "../../../../src/common/view/graph/PlottableProperty.js";
import { AXIS_SCALING, MAX_GRAPH_DATA_POINTS } from "../../../../src/MotionSensorConstants.js";

describe("GraphDataManager", () => {
  let transform: ChartTransform;
  let linePlot: LinePlot;
  let trailNode: Node;
  let manager: GraphDataManager;

  beforeEach(() => {
    transform = new ChartTransform({ viewWidth: 500, viewHeight: 300 });
    linePlot = new LinePlot(transform, []);
    trailNode = new Node();
    const [x, y] = [Orientation.HORIZONTAL, Orientation.VERTICAL];
    manager = new GraphDataManager(transform, linePlot, trailNode, MAX_GRAPH_DATA_POINTS, {
      verticalGridLineSet: new GridLineSet(transform, y, 1),
      horizontalGridLineSet: new GridLineSet(transform, x, 1),
      xTickMarkSet: new TickMarkSet(transform, x, 1),
      yTickMarkSet: new TickMarkSet(transform, y, 1),
      xTickLabelSet: new TickLabelSet(transform, x, 1),
      yTickLabelSet: new TickLabelSet(transform, y, 1),
    });
    manager.setAxisScaling(AXIS_SCALING.TIME, AXIS_SCALING.POSITION);
    manager.clearData();
  });

  it("starts an empty graph at time zero", () => {
    expect(transform.modelXRange.min).toBe(0);
    expect(transform.modelYRange.equals(AXIS_SCALING.POSITION.defaultRange)).toBe(true);
  });

  it("fits a small motion to most of the height, and never shows negative time", () => {
    manager.addDataPoints(
      Array.from({ length: 100 }, (_, i) => ({ x: i * 0.05, y: 1 + 0.1 * Math.sin(i * 0.05 * Math.PI) })),
    );
    expect(transform.modelXRange.min).toBe(0);
    expect(0.2 / transform.modelYRange.getLength()).toBeGreaterThan(0.8);
  });

  it("does not blow up a student standing still", () => {
    manager.addDataPoints([
      { x: 0, y: 1 },
      { x: 1, y: 1.001 },
    ]);
    expect(transform.modelYRange.getLength()).toBeCloseTo(AXIS_SCALING.POSITION.minimumSpan, 9);
  });

  it("breaks the line at a missing value", () => {
    manager.addDataPoints([
      { x: 0, y: 1 },
      { x: 1, y: null },
      { x: 2, y: 1 },
    ]);
    expect(linePlot.dataSet.map((point) => point?.x ?? null)).toEqual([0, null, 2]);
  });

  it("keeps the ranges a manual zoom chose while points arrive", () => {
    manager.addDataPoints([
      { x: 0, y: 1 },
      { x: 1, y: 1.5 },
    ]);
    const zoomed = new Range(0.2, 0.4);
    manager.setManuallyZoomed(true);
    transform.setModelXRange(zoomed);
    manager.addDataPoint(2, 5);
    expect(transform.modelXRange).toBe(zoomed);
    expect(linePlot.dataSet).toHaveLength(3);
  });

  it("moves the trail with the axes when they are fitted again", () => {
    manager.addDataPoints([
      { x: 0, y: 1 },
      { x: 1, y: 1.5 },
    ]);
    manager.setManuallyZoomed(true);
    transform.setModelXRange(new Range(0, 0.5));
    manager.updateTrail();
    manager.updateAxisRanges();
    const newestDot = trailNode.children.filter((dot) => dot.visible).at(-1);
    expect(newestDot?.centerX).toBeCloseTo(transform.modelToViewX(1), 6);
  });
});

describe("ConfigurableGraph", () => {
  const timeName = new StringProperty("Time");
  const positionName = new StringProperty("Position");
  const count = 3000;
  const time: PlottableProperty = {
    name: timeName,
    property: new Property(0),
    unit: "s",
    samples: () => Array.from({ length: count }, (_, i) => i * 0.02),
  };
  const position: PlottableProperty = {
    name: positionName,
    property: new Property(0),
    unit: "m",
    samples: () => Array.from({ length: count }, (_, i) => Math.sin(i * 0.02)),
  };
  let graph: ConfigurableGraph;

  beforeEach(() => {
    graph = new ConfigurableGraph([time, position], time, position, 500, 300, new Node(), MAX_GRAPH_DATA_POINTS);
  });

  afterEach(() => {
    graph.dispose();
    timeName.reset();
  });

  it("redraws a full recording a fixed number of times, however long it is", () => {
    const update = vi.spyOn(LinePlot.prototype, "update");
    graph.replot();
    expect(update.mock.calls.length).toBeLessThan(10);
    update.mockRestore();
  });

  it("translates its axis labels", () => {
    const labels = () =>
      graph
        .getSubtreeNodes()
        .filter((node) => node instanceof Text)
        .map((node) => node.string);
    expect(labels()).toContain("Time (s)");
    timeName.value = "Temps";
    expect(labels()).toContain("Temps (s)");
  });

  it("goes back to where it started on reset", () => {
    graph.setInitialLeftTop(64, 44);
    const start = graph.translation.copy();
    graph.translate(100, 50);
    graph.reset();
    expect(graph.translation.equals(start)).toBe(true);
  });
});
