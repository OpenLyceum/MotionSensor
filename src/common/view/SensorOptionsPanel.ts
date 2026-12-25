import { SENSOR_OPTIONS_PANEL_SETTINGS } from "../../MotionSensorConstants.js";
/**
 * SensorOptionsPanel.ts
 *
 * The Motion Sensor screen's measurement settings: the same four adjustments
 * PASCO's own software puts on a motion sensor's properties sheet — change sign,
 * zero at start, zero now / remove the zero offset, and the range.
 *
 * They are grouped in their own panel rather than mixed into the connection
 * panel because they answer a different question. The connection panel is about
 * whether there is a sensor; this one is about what its numbers mean.
 *
 * Every one of them is applied on the host, in {@link SensorPositionSource} —
 * see {@link SensorRange} for why the range is a filter here rather than a
 * command to the device.
 *
 * Change sign, zero now and remove zero are locked while a recording runs. Each
 * moves every reading after it at once, so mid-run it would put a step into
 * the trace — a jump in position and a spike in velocity and acceleration that
 * no one walked. Zero at start (which only arms the next run) and the range (a
 * filter on which echoes to believe, not a shift) stay available.
 */

import {
  type BooleanProperty,
  DerivedProperty,
  PatternStringProperty,
  type TReadOnlyProperty,
} from "scenerystack/axon";
import { toFixed } from "scenerystack/dot";
import type { Node } from "scenerystack/scenery";
import { HBox, RichText, Text, VBox } from "scenerystack/scenery";
import { PhetFont } from "scenerystack/scenery-phet";
import { Checkbox, ComboBox, RectangularPushButton } from "scenerystack/sun";
import { StringManager } from "../../i18n/StringManager.js";
import MotionSensorColors from "../../MotionSensorColors.js";
import { CONTROL_PANEL_WIDTH } from "../../MotionSensorConstants.js";
import { FLAT_PANEL_PUSH_BUTTON_OPTIONS, LIGHT_SURFACE_TEXT_FILL } from "../MotionSensorButtonOptions.js";
import { SIM_CHECKBOX_OPTIONS } from "../MotionSensorControlOptions.js";
import { MotionSensorPanel } from "../MotionSensorPanel.js";
import { RunState, type RunStateValue } from "../model/RunState.js";
import type { SensorPositionSource } from "../model/SensorPositionSource.js";
import { SensorRange, type SensorRangeValue } from "../model/SensorRange.js";
import { StateAnnouncer } from "../util/StateAnnouncer.js";

const TITLE_FONT = new PhetFont({ size: SENSOR_OPTIONS_PANEL_SETTINGS.TITLE_FONT_SIZE, weight: "bold" });
const LABEL_FONT = new PhetFont(SENSOR_OPTIONS_PANEL_SETTINGS.LABEL_FONT_SIZE);
const BUTTON_FONT = new PhetFont(SENSOR_OPTIONS_PANEL_SETTINGS.BUTTON_FONT_SIZE);
const READOUT_FONT = new PhetFont(SENSOR_OPTIONS_PANEL_SETTINGS.READOUT_FONT_SIZE);

/** Decimals on the zero-offset readout; a millimetre is finer than the sensor resolves. */
const OFFSET_DECIMALS: number = SENSOR_OPTIONS_PANEL_SETTINGS.OFFSET_DECIMALS;

export type SensorOptionsPanelOptions = {
  readonly source: SensorPositionSource;
  /** The recording's lifecycle; adjustments that would step the trace are locked while it records. */
  readonly runStateProperty: TReadOnlyProperty<RunStateValue>;
  /** Where the range combo box's popup goes, above everything else. */
  readonly listParent: Node;
};

export class SensorOptionsPanel extends MotionSensorPanel {
  /** Exposed so the ScreenView can order them in the PDOM. */
  public readonly changeSignCheckbox: Checkbox;
  public readonly zeroAtStartCheckbox: Checkbox;
  public readonly zeroNowButton: RectangularPushButton;
  public readonly removeZeroButton: RectangularPushButton;
  public readonly rangeComboBox: ComboBox<SensorRangeValue>;

  private readonly disposeSensorOptionsPanel: () => void;

  public constructor(providedOptions: SensorOptionsPanelOptions) {
    const source = providedOptions.source;
    const strings = StringManager.getInstance().getSensorOptionsStrings();

    const isIdleProperty = new DerivedProperty(
      [providedOptions.runStateProperty],
      (state) => state !== RunState.RECORDING,
    );

    const createCheckbox = (
      property: BooleanProperty,
      label: Text,
      enabledProperty?: TReadOnlyProperty<boolean>,
    ): Checkbox =>
      new Checkbox(property, label, {
        ...SIM_CHECKBOX_OPTIONS,
        accessibleName: label.stringProperty,
        ...(enabledProperty ? { enabledProperty: enabledProperty } : {}),
      });

    const changeSignCheckbox = createCheckbox(
      source.changeSignProperty,
      new Text(strings.changeSignStringProperty, {
        font: LABEL_FONT,
        fill: MotionSensorColors.textColorProperty,
        maxWidth: CONTROL_PANEL_WIDTH - SENSOR_OPTIONS_PANEL_SETTINGS.CHANGE_SIGN_CHECKBOX_MAX_WIDTH_OFFSET,
      }),
      isIdleProperty,
    );
    const zeroAtStartCheckbox = createCheckbox(
      source.zeroAtStartProperty,
      new Text(strings.zeroAtStartStringProperty, {
        font: LABEL_FONT,
        fill: MotionSensorColors.textColorProperty,
        maxWidth: CONTROL_PANEL_WIDTH - SENSOR_OPTIONS_PANEL_SETTINGS.ZERO_AT_START_CHECKBOX_MAX_WIDTH_OFFSET,
      }),
    );

    // Zeroing needs a reading to zero *to*, so it waits for a connection. The
    // source takes a one-shot reading of its own when nothing is being recorded.
    const canZeroNowProperty = new DerivedProperty(
      [source.isAvailableProperty, isIdleProperty],
      (available, idle) => available && idle,
    );
    const zeroNowButton = new RectangularPushButton({
      ...FLAT_PANEL_PUSH_BUTTON_OPTIONS,
      content: new Text(strings.zeroNowStringProperty, { font: BUTTON_FONT, fill: LIGHT_SURFACE_TEXT_FILL }),
      listener: () => {
        // Fire and forget: the outcome lands on the offset readout or on the
        // message below it. zeroNow() never rejects; the catch is belt and
        // braces, matching the source's own poll loop.
        source.zeroNow().catch(() => undefined);
      },
      accessibleName: strings.zeroNowStringProperty,
      enabledProperty: canZeroNowProperty,
    });

    const hasOffsetProperty = new DerivedProperty([source.zeroOffsetProperty], (offset) => offset !== 0);
    const canRemoveZeroProperty = new DerivedProperty(
      [hasOffsetProperty, isIdleProperty],
      (hasOffset, idle) => hasOffset && idle,
    );
    const removeZeroButton = new RectangularPushButton({
      ...FLAT_PANEL_PUSH_BUTTON_OPTIONS,
      content: new Text(strings.removeZeroStringProperty, { font: BUTTON_FONT, fill: LIGHT_SURFACE_TEXT_FILL }),
      listener: () => source.removeZeroOffset(),
      accessibleName: strings.removeZeroStringProperty,
      enabledProperty: canRemoveZeroProperty,
    });

    // The offset is invisible in the reading itself — the same 0.4 m can mean
    // two different places — so it is stated whenever there is one.
    const offsetValueProperty = new DerivedProperty([source.zeroOffsetProperty], (offset) =>
      toFixed(offset, OFFSET_DECIMALS),
    );
    const offsetProperty = new PatternStringProperty(strings.offsetPatternStringProperty, {
      offset: offsetValueProperty,
    });
    const offsetText = new Text(offsetProperty, {
      font: READOUT_FONT,
      fill: MotionSensorColors.textColorProperty,
      visibleProperty: hasOffsetProperty,
      maxWidth: CONTROL_PANEL_WIDTH - SENSOR_OPTIONS_PANEL_SETTINGS.OFFSET_TEXT_MAX_WIDTH_OFFSET,
    });

    // Without this a student would believe that zero is where they stand.
    const zeroFailedText = new RichText(strings.zeroFailedStringProperty, {
      font: READOUT_FONT,
      fill: MotionSensorColors.statusErrorColorProperty,
      visibleProperty: source.zeroFailedProperty,
      lineWrap: CONTROL_PANEL_WIDTH - SENSOR_OPTIONS_PANEL_SETTINGS.ZERO_FAILED_TEXT_LINE_WRAP_OFFSET,
    });

    const rangeComboBox = new ComboBox(
      source.rangeProperty,
      [
        { value: SensorRange.LONG, createNode: () => new Text(strings.rangeLongStringProperty, comboItemOptions()) },
        { value: SensorRange.SHORT, createNode: () => new Text(strings.rangeShortStringProperty, comboItemOptions()) },
      ],
      providedOptions.listParent,
      {
        cornerRadius: SENSOR_OPTIONS_PANEL_SETTINGS.RANGE_COMBO_BOX_CORNER_RADIUS,
        xMargin: SENSOR_OPTIONS_PANEL_SETTINGS.RANGE_COMBO_BOX_X_MARGIN,
        yMargin: SENSOR_OPTIONS_PANEL_SETTINGS.RANGE_COMBO_BOX_Y_MARGIN,
        buttonFill: MotionSensorColors.panelBackgroundColorProperty,
        buttonStroke: MotionSensorColors.panelBorderColorProperty,
        listFill: MotionSensorColors.panelBackgroundColorProperty,
        listStroke: MotionSensorColors.panelBorderColorProperty,
        highlightFill: MotionSensorColors.panelBorderColorProperty,
        accessibleName: strings.rangeStringProperty,
      },
    );

    const content = new VBox({
      align: "left",
      spacing: SENSOR_OPTIONS_PANEL_SETTINGS.CONSTRUCTOR_SPACING,
      preferredWidth: CONTROL_PANEL_WIDTH - 24,
      stretch: false,
      children: [
        new Text(strings.titleStringProperty, {
          font: TITLE_FONT,
          fill: MotionSensorColors.textColorProperty,
          maxWidth: CONTROL_PANEL_WIDTH - SENSOR_OPTIONS_PANEL_SETTINGS.CONSTRUCTOR_MAX_WIDTH_OFFSET,
        }),
        changeSignCheckbox,
        zeroAtStartCheckbox,
        // One per row: side by side the two labels are wider than the control
        // column, and a panel that sticks out past its neighbours reads as a
        // mistake.
        new VBox({
          align: "left",
          spacing: SENSOR_OPTIONS_PANEL_SETTINGS.ITEM_4_SPACING,
          children: [zeroNowButton, removeZeroButton],
        }),
        offsetText,
        zeroFailedText,
        new HBox({
          spacing: SENSOR_OPTIONS_PANEL_SETTINGS.CONSTRUCTOR_SPACING,
          children: [
            new Text(strings.rangeStringProperty, {
              font: LABEL_FONT,
              fill: MotionSensorColors.textColorProperty,
              maxWidth: CONTROL_PANEL_WIDTH - 140,
            }),
            rangeComboBox,
          ],
        }),
      ],
    });

    super(content, { minWidth: CONTROL_PANEL_WIDTH });

    this.changeSignCheckbox = changeSignCheckbox;
    this.zeroAtStartCheckbox = zeroAtStartCheckbox;
    this.zeroNowButton = zeroNowButton;
    this.removeZeroButton = removeZeroButton;
    this.rangeComboBox = rangeComboBox;

    const announcer = new StateAnnouncer(this);
    const announceZeroFailed = (failed: boolean) => {
      if (failed) {
        announcer.announce(strings.zeroFailedStringProperty.value);
      }
    };
    source.zeroFailedProperty.lazyLink(announceZeroFailed);
    const announceOffset = () => announcer.announce(offsetProperty.value);
    offsetProperty.lazyLink(announceOffset);

    this.disposeSensorOptionsPanel = () => {
      source.zeroFailedProperty.unlink(announceZeroFailed);
      offsetProperty.unlink(announceOffset);
      // The control subtree first: controls hold listeners on the Properties below.
      content.disposeSubtree();
      for (const disposable of [
        offsetProperty,
        offsetValueProperty,
        canRemoveZeroProperty,
        hasOffsetProperty,
        canZeroNowProperty,
        isIdleProperty,
      ]) {
        disposable.dispose();
      }
    };
  }

  public override dispose(): void {
    this.disposeSensorOptionsPanel();
    super.dispose();
  }
}

/** Item labels sit on the panel fill, so they take the panel's text colour. */
function comboItemOptions() {
  return { font: LABEL_FONT, fill: MotionSensorColors.textColorProperty };
}
