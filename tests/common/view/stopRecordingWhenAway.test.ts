/** A recording must not outlive the student's attention to its screen. */

import { BooleanProperty } from "scenerystack/axon";
import { afterEach, expect, it, vi } from "vitest";
import { stopRecordingWhenAway } from "../../../src/common/view/stopRecordingWhenAway.js";

afterEach(() => {
  vi.restoreAllMocks();
});

it("stops the recording when the screen is left or the page is hidden", () => {
  const activeProperty = new BooleanProperty(true);
  const stopRecording = vi.fn();
  stopRecordingWhenAway({ activeProperty: activeProperty, hasModel: () => true, model: { stopRecording } });
  expect(stopRecording).not.toHaveBeenCalled();

  activeProperty.value = false;
  expect(stopRecording).toHaveBeenCalledTimes(1);
  activeProperty.value = true;
  expect(stopRecording).toHaveBeenCalledTimes(1);

  const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  document.dispatchEvent(new Event("visibilitychange"));
  expect(stopRecording).toHaveBeenCalledTimes(2);
  visibility.mockReturnValue("visible");
  document.dispatchEvent(new Event("visibilitychange"));
  expect(stopRecording).toHaveBeenCalledTimes(2);
});
