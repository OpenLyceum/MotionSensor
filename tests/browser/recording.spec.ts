/** What only a real browser shows: pointer gestures, focus, announcements, the table and layout. */

import { expect, type Page, test } from "@playwright/test";
import type { Bounds2, Range, Vector2 } from "scenerystack/dot";
import type { MotionSensorModel } from "../../src/common/model/MotionSensorModel.js";
import type { SensorPositionSource } from "../../src/common/model/SensorPositionSource.js";

type SceneNode = {
  constructor: { name: string };
  children: SceneNode[];
  visible: boolean;
  bounds: Bounds2;
  globalBounds: Bounds2;
  translation: Vector2;
  chartTransform?: { modelXRange: Range; modelYRange: Range };
  headerBar?: SceneNode;
  chartRectangle?: SceneNode;
};
type Viewed = {
  model: MotionSensorModel & { sensorSource: SensorPositionSource };
  view: SceneNode & { layoutBounds: Bounds2; graph: SceneNode; reset(): void };
};
type SimWindow = {
  announcements: string[];
  /** Echo distance the fake sensor answers with, in metres. */
  echoMetres: number;
  phet: { joist: { sim: { selectedScreenProperty: { value: Viewed }; simScreens: Viewed[] } } };
};

/** Records every text put in an aria-live region from now on. */
async function recordAnnouncements(page: Page): Promise<void> {
  await page.evaluate(() => {
    const announcements: string[] = [];
    (window as unknown as SimWindow).announcements = announcements;
    for (const region of document.querySelectorAll("[aria-live]")) {
      new MutationObserver(() => {
        const text = region.textContent?.trim();
        if (text) {
          announcements.push(text);
        }
      }).observe(region, { childList: true, characterData: true, subtree: true });
    }
  });
}

const spoken = (page: Page) =>
  page.evaluate(() => (window as unknown as SimWindow).announcements.join(" | ").replace(/[\u202a-\u202e]/g, ""));

/** Where the graph is, what it shows, and the middle of its plot and header on the page. */
const readGraph = (page: Page) =>
  page.evaluate(() => {
    const { graph } = (window as unknown as SimWindow).phet.joist.sim.selectedScreenProperty.value.view;
    const middle = (node?: SceneNode) => ({ x: node?.globalBounds.centerX ?? 0, y: node?.globalBounds.centerY ?? 0 });
    const ranges = graph.chartTransform;
    return {
      x: [ranges?.modelXRange.min ?? 0, ranges?.modelXRange.max ?? 0] as const,
      y: [ranges?.modelYRange.min ?? 0, ranges?.modelYRange.max ?? 0] as const,
      plot: middle(graph.chartRectangle),
      plotWidth: graph.chartRectangle?.globalBounds.width ?? 0,
      header: { x: graph.headerBar?.globalBounds.minX ?? 0, y: graph.headerBar?.globalBounds.centerY ?? 0 },
      translation: [graph.translation.x, graph.translation.y] as const,
    };
  });

async function openSimulation(page: Page): Promise<void> {
  await page.goto("/?screens=1&ea");
  await page.getByRole("button", { name: "Start recording" }).waitFor({ state: "attached" });
}

test("the plot and the whole graph follow the pointer at any window size", async ({ page }) => {
  for (const viewport of [
    { width: 700, height: 450 },
    { width: 2048, height: 1400 },
  ]) {
    await page.setViewportSize(viewport);
    await openSimulation(page);
    const before = await readGraph(page);
    await page.mouse.move(before.plot.x, before.plot.y);
    await page.mouse.down();
    for (let i = 1; i <= 6; i++) {
      await page.mouse.move(before.plot.x + 10 * i, before.plot.y);
    }
    await page.mouse.up();
    const panned = await readGraph(page);
    const unitsPerPixel = (before.x[1] - before.x[0]) / before.plotWidth;
    expect((before.x[0] - panned.x[0]) / unitsPerPixel).toBeCloseTo(60, 0);

    const grip = { x: before.header.x + 6, y: before.header.y };
    await page.mouse.move(grip.x, grip.y);
    await page.mouse.down();
    await page.mouse.move(grip.x + 20, grip.y + 10);
    await page.mouse.move(grip.x + 40, grip.y + 10);
    await page.mouse.up();
    const moved = await readGraph(page);
    expect(moved.header.x - before.header.x).toBeCloseTo(40, 0);

    // The header cannot be dropped off the screen, and Reset All brings it home.
    await page.mouse.move(grip.x + 40, grip.y + 10);
    await page.mouse.down();
    await page.mouse.move(viewport.width - 1, 1);
    await page.mouse.up();
    const cornered = await readGraph(page);
    expect(cornered.header.y).toBeGreaterThan(0);
    await page.getByRole("button", { name: "Reset All" }).press("Enter");
    expect((await readGraph(page)).translation).toEqual(before.translation);
  }
});

test("arrow keys pan the same way as the buttons, and move and resize the graph", async ({ page }) => {
  await openSimulation(page);
  const start = await readGraph(page);
  await page.getByRole("button", { name: "Pan left" }).press("Enter");
  expect((await readGraph(page)).x[0]).toBeLessThan(start.x[0]);
  await page.getByRole("button", { name: "Rescale the axes to fit the data" }).press("Enter");
  expect((await readGraph(page)).x).toEqual(start.x);
  await page
    .getByLabel("Graph plot area")
    .or(page.getByText("Graph plot area", { exact: true }))
    .first()
    .focus();
  await page.keyboard.press("ArrowLeft", { delay: 300 });
  expect((await readGraph(page)).x[0]).toBeLessThan(start.x[0]);
  await page.keyboard.press("ArrowUp", { delay: 300 });
  expect((await readGraph(page)).y[0]).toBeGreaterThan(start.y[0]);

  await page.getByRole("application", { name: "Move the graph" }).focus();
  await page.keyboard.press("ArrowRight", { delay: 300 });
  expect((await readGraph(page)).translation[0]).toBeGreaterThan(start.translation[0]);
  await page.getByRole("application", { name: "Resize the graph" }).focus();
  await page.keyboard.press("ArrowLeft", { delay: 300 });
  expect((await readGraph(page)).plotWidth).toBeLessThan(start.plotWidth);
});

test("a recording keeps the focus, is announced, and can be read as a table", async ({ page }) => {
  await openSimulation(page);
  const walker = page.getByRole("slider", { name: "Walker" });
  await expect(walker).toHaveAttribute("aria-valuetext", /1\.00 meters from the sensor/);
  await walker.focus();
  await page.keyboard.press("ArrowRight", { delay: 300 });
  await expect(walker).not.toHaveAttribute("aria-valuenow", "1");

  await recordAnnouncements(page);
  await page.getByRole("checkbox", { name: "Show table" }).press("Space");
  await page.getByRole("button", { name: "Start recording" }).press("Enter");
  const stop = page.getByRole("button", { name: "Stop recording" });
  await expect(stop).toBeFocused();
  await expect.poll(() => spoken(page)).toMatch(/Recording\./);
  await page.waitForFunction(
    () =>
      (window as unknown as SimWindow).phet.joist.sim.selectedScreenProperty.value.model.getPositionSamples().length >
      25,
  );
  await stop.press("Enter");
  await expect(page.getByRole("button", { name: "Start recording" })).toBeFocused();
  await expect.poll(() => spoken(page)).toMatch(/Recording stopped after \d seconds\./);

  const table = page.getByRole("table", { name: "Recorded data" });
  await expect(table.getByRole("columnheader")).toHaveText(["Time (s)", "Position (m)"]);
  await expect(table.getByRole("row")).toHaveCount(11);
  await expect(table.getByRole("cell").first()).toHaveText(/^\d\.\d{3}$/);

  await page.getByRole("button", { name: /Vertical axis/ }).press("Enter");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect.poll(() => spoken(page)).toMatch(/Vertical axis is now Velocity\. The graph was redrawn\./);
});

test("leaving the screen ends the recording", async ({ page }) => {
  await page.goto("/?homeScreen=false&ea");
  await page.getByRole("button", { name: "Start recording" }).first().press("Enter", { timeout: 20_000 });
  const states = await page.evaluate(() => {
    const { sim } = (window as unknown as SimWindow).phet.joist;
    const { model } = sim.selectedScreenProperty.value;
    const before = model.runStateProperty.value;
    const other = sim.simScreens.find((screen) => screen.model !== model);
    if (other === undefined) {
      throw new Error("no other screen");
    }
    sim.selectedScreenProperty.value = other;
    return [before, model.runStateProperty.value];
  });
  expect(states).toEqual(["recording", "stopped"]);
});

/** A Bluetooth motion sensor that answers every read with `window.echoMetres`. */
async function addFakeBluetoothSensor(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const simWindow = window as unknown as SimWindow;
    simWindow.echoMetres = 1;
    const notify = Object.assign(new EventTarget(), {
      value: null as DataView | null,
      startNotifications: () => Promise.resolve(),
      stopNotifications: () => Promise.resolve(),
      writeValueWithoutResponse: () => Promise.resolve(),
    });
    const command = {
      writeValueWithoutResponse: (data: ArrayBuffer) => {
        if (new Uint8Array(data)[0] === 0x05) {
          setTimeout(() => {
            const echo = Math.floor((simWindow.echoMetres * 2_000_000) / 344);
            notify.value = new DataView(new Uint8Array([0xc0, 0, 0x05, echo & 0xff, echo >> 8]).buffer);
            notify.dispatchEvent(new Event("characteristicvaluechanged"));
          }, 20);
        }
        return Promise.resolve();
      },
    };
    const server = {
      connected: true,
      disconnect: () => {
        server.connected = false;
      },
      getPrimaryService: () =>
        Promise.resolve({
          getCharacteristic: (uuid: string) => Promise.resolve(uuid.includes("-0003-") ? notify : command),
        }),
    };
    const connect = () => {
      server.connected = true;
      return Promise.resolve(server);
    };
    const device = Object.assign(new EventTarget(), { name: "Motion Sensor 123-456", gatt: { connect: connect } });
    Object.defineProperty(navigator, "bluetooth", { value: { requestDevice: () => Promise.resolve(device) } });
  });
}

test("the sensor screen says what the sensor is doing, and draws the student only once seen", async ({ page }) => {
  await addFakeBluetoothSensor(page);
  await page.goto("/?screens=2&ea");
  const connect = page.getByRole("button", { name: /over Bluetooth/ });
  await connect.waitFor({ state: "attached" });
  await recordAnnouncements(page);
  await connect.press("Enter");
  await expect(page.getByRole("button", { name: "Disconnect the motion sensor" })).toBeFocused();
  await expect.poll(() => spoken(page)).toMatch(/Connected/);
  const hasPosition = () =>
    page.evaluate(
      () =>
        (window as unknown as SimWindow).phet.joist.sim.selectedScreenProperty.value.model.sensorSource
          .hasPositionProperty.value,
    );
  expect(await hasPosition()).toBe(false);

  await page.getByRole("button", { name: "Start recording" }).press("Enter");
  await expect.poll(hasPosition).toBe(true);
  await page.evaluate(() => {
    (window as unknown as SimWindow).echoMetres = 0;
  });
  await expect.poll(() => spoken(page)).toMatch(/No reading from the sensor\./);
  await page.getByRole("button", { name: "Stop recording" }).press("Enter");

  await page.getByRole("button", { name: "Zero Sensor Now" }).press("Enter");
  await expect.poll(() => spoken(page)).toMatch(/No reading, so the zero did not change\./);
});

test("the sensor controls never reach Reset All or leave the screen", async ({ page }) => {
  await addFakeBluetoothSensor(page);
  for (const locale of ["en", "fr", "es"]) {
    await page.goto(`/?screens=2&ea&showDiagnostics=true&locale=${locale}`);
    await page.locator("button").first().waitFor({ state: "attached" });
    const measure = () =>
      page.evaluate(() => {
        const { view } = (window as unknown as SimWindow).phet.joist.sim.selectedScreenProperty.value;
        const find = (name: string): SceneNode | undefined =>
          view.children.find((child) => child.constructor.name.includes(name));
        const reset = find("ResetAllButton");
        const column = view.children.find((child) =>
          child.children.some((c) => c.constructor.name.includes("SensorPanel")),
        );
        if (!(reset && column)) {
          throw new Error("nodes not found");
        }
        const { bounds } = column;
        return {
          overlaps: bounds.intersectsBounds(reset.bounds),
          bottomMargin: view.layoutBounds.maxY - bounds.maxY,
          width: bounds.width,
        };
      });
    // Every message that can show at once: connected with an offset, no reading
    // for the recording, and a zero that failed; then an error.
    await page.evaluate(async () => {
      const { sensorSource: source } = (window as unknown as SimWindow).phet.joist.sim.selectedScreenProperty.value
        .model;
      await source.connect("bluetooth");
      await source.zeroNow();
      (window as unknown as SimWindow).echoMetres = 0;
      await source.zeroNow();
    });
    const connected = await measure();
    expect(connected.overlaps).toBe(false);
    expect(connected.bottomMargin).toBeGreaterThanOrEqual(0);
    await page.screenshot({ path: test.info().outputPath(`sensor-${locale}.png`) });
    await page.evaluate(() => {
      const { sensorSource: source } = (window as unknown as SimWindow).phet.joist.sim.selectedScreenProperty.value
        .model;
      source.connectionStateProperty.value = "error";
      source.errorProperty.value = "connectFailed";
    });
    const failed = await measure();
    expect(failed.overlaps).toBe(false);
    expect(failed.bottomMargin).toBeGreaterThanOrEqual(0);
    await page.screenshot({ path: test.info().outputPath(`error-${locale}.png`) });
  }
});
