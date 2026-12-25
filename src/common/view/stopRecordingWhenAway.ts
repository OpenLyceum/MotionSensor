/**
 * stopRecordingWhenAway.ts
 *
 * Ends a recording when the student leaves its screen or hides the page.
 *
 * A screen that is not showing is not stepped, so its recording would stand
 * still while the sensor went on ranging, and would later resume as if no time
 * had passed, joining two separate moments with a jump nobody made.
 */

import type { TReadOnlyProperty } from "scenerystack/axon";
import type { MotionSensorModel } from "../model/MotionSensorModel.js";

/** The part of a joist Screen this needs. `model` throws until `hasModel()`. */
type ScreenWithRecording = {
  readonly activeProperty: TReadOnlyProperty<boolean>;
  hasModel(): boolean;
  readonly model: Pick<MotionSensorModel, "stopRecording">;
};

/** Screens live as long as the page, so neither listener is ever removed. */
export function stopRecordingWhenAway(screen: ScreenWithRecording): void {
  const stop = () => {
    if (screen.hasModel()) {
      screen.model.stopRecording();
    }
  };
  screen.activeProperty.lazyLink((isActive) => {
    if (!isActive) {
      stop();
    }
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") {
      stop();
    }
  });
}
