/**
 * StateAnnouncer.ts
 *
 * Speaks changes of state to a screen reader: what a panel shows a sighted user
 * the moment it happens, and what a screen-reader user would otherwise have to
 * go looking for.
 *
 * One announcer speaks for one panel. A state that is passed through on the way
 * to another is not spoken, only where things settled: starting a recording, for
 * example, goes through "waiting" even when the first reading is already there.
 */

import type { Node } from "scenerystack/scenery";
import { Utterance } from "scenerystack/utterance-queue";
import { STATE_ANNOUNCER_SETTINGS } from "../../MotionSensorConstants.js";
import MotionSensorNamespace from "../../MotionSensorNamespace.js";

export class StateAnnouncer {
  private readonly node: Node;
  private readonly utterance = new Utterance({ alertStableDelay: STATE_ANNOUNCER_SETTINGS.STABLE_DELAY_MS });

  /** @param node - speaks only while this is displayed, so a hidden screen stays silent */
  public constructor(node: Node) {
    this.node = node;
  }

  public announce(message: string): void {
    this.utterance.alert = message;
    this.node.addAccessibleContextResponse(this.utterance, "queue");
  }
}

MotionSensorNamespace.register("StateAnnouncer", StateAnnouncer);
