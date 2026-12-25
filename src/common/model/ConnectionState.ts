/**
 * ConnectionState.ts
 *
 * Lifecycle of the Web Bluetooth link to the PASCO Wireless Motion Sensor.
 *
 * A cancelled device picker is NOT an error — it returns to DISCONNECTED. ERROR
 * is reserved for a link that failed or dropped, and always carries a reason
 * on the source's `errorProperty`.
 */

import MotionSensorNamespace from "../../MotionSensorNamespace.js";

export const ConnectionState = {
  DISCONNECTED: "disconnected",
  CONNECTING: "connecting",
  CONNECTED: "connected",
  ERROR: "error",
} as const;

export type ConnectionStateValue = (typeof ConnectionState)[keyof typeof ConnectionState];

MotionSensorNamespace.register("ConnectionState", ConnectionState);
