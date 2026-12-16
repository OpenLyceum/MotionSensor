# Implementation notes — Motion Sensor

Architecture, and the things that will bite.

## Shape of the sim

```
src/
  init.ts assert.ts splash.ts brand.ts main.ts   ← bootstrap chain, do not reorder
  MotionSensorColors.ts MotionSensorConstants.ts MotionSensorNamespace.ts
  i18n/            StringManager.ts + strings_{en,es,fr}.json
  preferences/     model, node, motionSensorQueryParameters.ts
  common/
    model/         recording state machine, trace + derivatives, sources
      hardware/    MotionSensorDevice.ts, BluetoothMotionSensor.ts, UsbMotionSensor.ts, PascoMotionProtocol.ts
    view/          graph, play area, controls — ONE ScreenView for both screens
      graph/       ConfigurableGraph (copy-fork; see below)
  simulation/      SimulationScreen + SimulationModel + summary content
  sensor/          SensorScreen + SensorModel + summary content
```

The two screens are thin. `MotionSensorModel` holds the entire activity;
`SimulationModel` and `SensorModel` are ten-line subclasses that pick a
source, and both screens instantiate the **same** `MotionSensorScreenView`. Two
view options carry the whole difference:

- `writablePositionProperty` — present on the Simulation screen, makes the
  walker draggable.
- `sensorSource` — present on the Motion Sensor screen, adds the connection
  panel and makes the walker follow the hardware.

This is deliberate: a student who has done the mouse version should recognise
the sensor version instantly, and the only way to guarantee that is for it to be
literally the same view.

## The source abstraction

`TPositionSource` is the seam. It answers one question — where is the walker
right now, in metres from the sensor — and the model samples that answer on its
own fixed clock.

This differs from `RadioactivityAndMeasurements`'s `TCountSource` on purpose. That
contract exposes a monotonically increasing total so a mismatch between the
sim's clock and the device's cannot lose events; totals can be differenced over
any interval. Position is a continuous signal that is **sampled**, not
accumulated, so latest-value semantics are the right contract here. Copying the
counting trick would have been the obvious mistake.

`step(dt)` is a no-op on the sensor source, and deliberately so rather than
unimplemented: the sensor keeps ranging whether or not the sim is stepping, and
pretending otherwise would make a backgrounded tab look like a stationary
student.

## The PASCO link

The sim implements only the PASCO packets needed by the Wireless Motion Sensor,
following the dependency-free client in `RadioactivityAndMeasurements`. The
PS-3219 lives on GATT service 1; the sample it answers with is a two-byte
little-endian echo time in microseconds.

### Three things worth knowing

1. **Responses are asymmetric.** The one-shot command is written to service 1,
   but its response arrives on device service 0. Subscribe to service 0 before
   sending the keepalive or reads. Routing that packet only as device metadata
   leaves the sensor decoder empty and turns every sample into a false zero.

2. **`connect()` never rejects to the UI.** Connection outcomes are UI state, not
   exceptions. The button listener stays synchronous so the browser still sees a
   user gesture, and every outcome lands on `connectionStateProperty` /
   `errorMessageProperty`. A dismissed device picker returns to DISCONNECTED
   with no error — cancelling is not failing.

3. **Polled over Bluetooth, streamed over USB.** `readEchoTime` is one round
   trip. The poll loop is re-entrancy guarded and tolerates
   `MAXIMUM_CONSECUTIVE_FAILURES` dropped reads before declaring an error;
   skipping a tick is harmless because the model samples the latest value. A
   transport that can carry a stream (USB) instead puts the device on its own
   clock at `pollIntervalMs`; if it pushes nothing within a second the source
   stops it and polls.

### Two transports, one device interface

`TMotionSensorDevice` (`src/common/model/hardware/MotionSensorDevice.ts`) is the seam
between `BluetoothMotionSensor` and `UsbMotionSensor`; the PASCO packets are
identical and only the envelope differs. The panel shows one Connect button per
transport the browser supports, and the click picks the transport.

All four files under `src/common/model/hardware/` (`MotionSensorDevice.ts`,
`BluetoothMotionSensor.ts`, `UsbMotionSensor.ts`, `PascoMotionProtocol.ts`) are
**copied from MotionMatch**, where the USB framing, the bridge-enable control
transfer and the stream packet layout were recovered — its
`doc/implementation-notes.md` has the full account. Fixes to either copy have to
be ported by hand. Two fixes worth knowing:

- WebUSB cannot cancel a `transferIn`, so a read that outruns its deadline is
  kept and awaited again by the next read, never abandoned — an abandoned one
  swallows the device's next packet and leaves every later read one behind.
- `UsbMotionSensor` serializes `startStreaming()` and `stopStreaming()` via
  `startPromise` / `stopPromise` so overlapping stream control cannot race
  asynchronous USB writes, and removes its `navigator.usb` `disconnect` listener
  inside `handleDisconnect` on unexpected removal.

## The configurable graph

`src/common/view/graph/` is a **copy-fork**, not a dependency. The same component
lives in OscillationsAndChaos, Resonance, ACPhasor and TrackLab, each drifted
from the others; there is no shared package to import. This copy is ACPhasor's
(the only one with real `dispose()` support, which the memory-leak suite needs)
with OscillationsAndChaos's accessibility work — accessible names on the zoom and
pan buttons, `accessibleName` / `accessibleHelpText` (`graph.plotArea` /
`graph.plotAreaHelp`) on the focusable `ChartRectangle` (read through
`StringManager.getGraphA11yStrings()`, stored under the `graph` block in
`strings_*.json`), and the spoken axis-change announcement — added back on top.
A fix made here has to be ported to the others by hand, and vice versa.

Four decisions are specific to this sim:

- **Points come from `model.sampleEmitter`, not from `step()`.** Upstream calls
  `addDataPoint()` once per animation frame, which spaces points by frame time;
  here the model owns a fixed clock — at whichever rate the student chose — and
  the view listens to it. It is the same reason sample times are integer
  multiples of the period.
- **The graph is disposed explicitly** by the ScreenView rather than relying on
  child disposal, so its combo boxes, derived Properties and pointer listeners
  come down with it. `ConfigurableGraph.dispose()` also disposes
  `controlButtonsPanel.disposeSubtree()` and `chartRectangle.dispose()` so
  sim-lifetime accessible-name links do not retain a disposed graph.
- **Pinch-zoom distance is guarded against zero.** `GraphInteractionHandler`
  clamps the touch separation to `GRAPH_INTERACTION_HANDLER_SETTINGS.MIN_PINCH_DISTANCE`
  (1 px) so touching fingers never divide by zero and push an infinite range into
  `ChartTransform`.
- **Changing an axis replots rather than clearing.** Upstream blanks the graph
  when an axis changes, which is right when the sim regenerates data every frame
  and useless for a one-shot recording — a student would have to walk the motion
  again for every pair of axes. Each `PlottableProperty` therefore carries an
  optional `samples` accessor, and `ConfigurableGraph.replot()` rebuilds the
  series from the recorded values. The four series must stay index-aligned;
  they all come off the same clock, so they are.

## The data table

`DataTableNode` is the same recording read as numbers: two columns chosen from
the **same `PlottableProperty` list the graph's axes use**, so a name means one
series in both places and the columns stay aligned row for row — every series
comes off the one clock.

Three decisions worth knowing:

- **It reads `samples()`, not `property.value`.** The table is a view of the
  trace, so scrolling back through a finished recording shows what was recorded
  rather than what the walker is doing now. It follows the newest row while a
  recording grows and stops following the moment a student scrolls away from the
  end, the way a log window does.
- **It opens over the graph, not beside it.** Both are views of the same
  recording and the screen has no third place to put one. The table is tucked
  into the graph's top-right corner, clear of the axis pickers; the graph is
  draggable and both are one checkbox away, so a student who wants both moves the
  graph, and one who only wants numbers turns the graph off.
- **The CSV is `dataTableCsv.ts`, pure and tested.** The file leaves the sim for
  a spreadsheet where nobody checks it against the graph again, so column
  alignment, the heading row and the decimal count are pinned by tests rather
  than by eye. The download writes exactly the two columns on screen.

Like the graph, the table is **disposed explicitly** by the ScreenView:
`DataTableNode.dispose()` calls `content.disposeSubtree()` (covering both combo
boxes, scroll/download buttons, and the footer `Text`) and disposes
`downloadLabel` (since `ButtonNode` wraps its content) *before* disposing the
Properties they listen to, so sim-lifetime string links cannot keep a disposed
table alive.

## Sensor options

`SensorOptionsPanel` offers the four adjustments PASCO's own software puts on a
motion sensor's properties sheet. All four are applied host-side in
`SensorPositionSource`, in one place and one order — see doc/model.md — and the
arithmetic itself lives in `sensorMeasurement.ts`, pure and unit-tested, because
the transport underneath it cannot be exercised in CI at all.

The range is the one to be careful about. On the device it is a receiver gain
ramp that PASCO's software sets over the link; PASCO's configuration opcodes are
not part of the protocol this sim speaks, so here it is an acceptance window on
the echo distance (`SensorRange`). If the opcode is ever documented, the switch
belongs in `PascoMotionProtocol.ts` and this gate becomes the fallback for
devices that reject it.

## Things that will bite

- **Both pickers need a user gesture.** The `requestDevice()` call in each
  transport's `connect()` is reached synchronously for that reason. Do not
  `await` anything ahead of it.
- **A streaming device must be told to stop.** Clearing a timer silences a
  polled sensor; a streamed one keeps its own clock until `STOP_SAMPLING`
  arrives, and USB keeps it powered. `stopSampling()` always asks
  `stopStreaming()`, which knows whether a stop is owed.
- **The sample rate is captured at Record, not read per tick.** A rate change
  mid-run would put two spacings on one trace and make `index × period` disagree
  with the samples already taken; `Trace` holds its own window size for the same
  reason, so a rate chosen for the next run cannot re-shape the velocity curve
  already on screen.
- **Derivative windows are durations, not sample counts.** `windowSamplesForRate`
  turns 0.2 s into samples, so the same walk reads as the same speed at 5 Hz and
  at 50 Hz.
- **Do not accumulate recording time in a float.** Sample times come from an
  integer index times the period. An earlier version of the sibling MotionMatch
  added 0.05 repeatedly and ended runs one sample early; the tests pin this.
- **`dispose()` must be idempotent.** Axon Properties throw when disposed twice,
  and the fleet memory-leak suite disposes twice on purpose. `MotionSensorModel`
  guards with an `isDisposed` flag.
- **`positionProperty` has two owners.** While idle it mirrors the source, so a
  position axis is live before the first press of Record; while recording, the
  fixed clock writes it, so the value the graph samples is exactly the one that
  went into the trace. Collapse the two and they will drift apart.
- **`ScreenView` throws if you set `pdomOrder` on itself.** The traversal order
  lives on a wrapper `Node` child.
- **The Preferences dialog is always light**, whatever colour profile the sim is
  in. Labels there use `controlSurfaceTextColorProperty`, never
  `textColorProperty`.
- **`LocalizedString` suffixes every leaf key.** The position axis name is
  `axes.positionStringProperty`, not `axes.position`. Getting this wrong renders
  the literal string `undefined` rather than failing.

## Query parameters

| Parameter | Default | Purpose |
|---|---|---|
| `?showDiagnostics` | false | Show the device's measurement list and raw readings; accepts bare `?showDiagnostics` or `?showDiagnostics=true` (also in Preferences → Simulation) |
| `?pollIntervalMs=` | 40 | Sensor sample period (poll or stream); raise it when debugging a flaky link |
| `?sensorStreaming=` | true | `false` forces polling on a transport that could stream (USB) |
| `?usbBringUp=` | off | `probe` claims a USB device and reports its descriptors without sending anything, so Record stays disabled; `all` drops the vendor filter; `probeAll` does both |

## Testing

Requires Node >= 26 (`engines.node` / `devEngines.runtime`); TypeScript tooling
scripts run natively with `node`.

Transports cannot be exercised headless, which is exactly why the pure layers
are covered under `npm test` (Vitest):

- `tests/common/model/motionMath.test.ts` — the differentiator, including its ends
- `tests/common/model/MotionSensorModel.test.ts` — recording state machine,
  exact sample times, dt clamp, derivative signs, and duration cap
- `tests/common/model/SensorPositionSource.test.ts` — stream-silence watchdog
  and zero-at-start against a mocked USB device
- `tests/common/model/sensorMeasurement.test.ts` — range gate, zeroing, sign flip
- `tests/common/view/dataTableCsv.test.ts` — CSV headings, alignment, decimals
- `tests/sensor/model/PascoMotionProtocol.test.ts` — wire format, both envelopes
- `tests/sensor/model/UsbMotionSensor.test.ts` — stream stop always sent;
  timed-out read never costs the next answer
- `tests/memory-leak.test.ts` — WeakRef/GC regression suite (`MotionSensorModel`,
  plus `describeDisposalLeaks` with `keepAlive` helpers over
  `PointerPositionSource`, `SensorPositionSource`,
  `SimulationScreenSummaryContent`, `SensorScreenSummaryContent`,
  `GraphControlsPanel`, `PlayAreaNode`, `DataTableNode`, and `ConfigurableGraph`,
  and `expectNoListenerGrowth` listener-count assertions for `DataTableNode` and
  `ConfigurableGraph`)

Additional checks:

- `npm run test:soak` — headless (`tests/soak/headless.soak.ts` via
  `npm run test:soak:headless`) and browser Reset-All (`tests/soak/browser.spec.ts`
  via `npm run test:soak:browser`) memory soaks
- `npm run test:fuzz` (`test:fuzz:quick`, `test:fuzz:long`) — exercises real
  construction of both screens in a browser (`tests/fuzz/fuzz.spec.ts`); run
  `npm run test:fuzz:quick` after touching anything in the sensor path or graph
- `npm run test:architecture` — Node test runner specs
  (`tests/architecture.node-test.ts`, `tests/biome-plugins.node-test.ts`)

CI gate: `npm run lint && npm run check && npm run check:architecture && npm run check:unused && npm run build && npm test`.
