/** The Bluetooth client, against a mocked GATT server. */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BluetoothMotionSensor } from "../../../src/common/model/hardware/BluetoothMotionSensor.js";
import { DeviceSelectionCancelled } from "../../../src/common/model/hardware/MotionSensorDevice.js";

const READ_ONE_SAMPLE = 0x05;

class FakeCharacteristic extends EventTarget {
  public value: DataView | null = null;
  public readonly writes: number[][] = [];

  public writeValueWithoutResponse(command: ArrayBuffer): Promise<void> {
    this.writes.push([...new Uint8Array(command)]);
    return Promise.resolve();
  }

  public startNotifications(): Promise<this> {
    return Promise.resolve(this);
  }

  public stopNotifications(): Promise<this> {
    return Promise.resolve(this);
  }

  public notify(...bytes: number[]): void {
    this.value = new DataView(new Uint8Array(bytes).buffer);
    this.dispatchEvent(new Event("characteristicvaluechanged"));
  }
}

class FakeBluetoothDevice extends EventTarget {
  public readonly name = "Motion Sensor";
  public readonly characteristics = new Map<string, FakeCharacteristic>();
  public readonly gatt = {
    connected: false,
    connect: () => {
      this.gatt.connected = true;
      return Promise.resolve(this.gatt);
    },
    disconnect: () => {
      this.gatt.connected = false;
      this.dispatchEvent(new Event("gattserverdisconnected"));
    },
    getPrimaryService: () =>
      Promise.resolve({ getCharacteristic: (uuid: string) => Promise.resolve(this.characteristic(uuid)) }),
  };

  private characteristic(uuid: string): FakeCharacteristic {
    const existing = this.characteristics.get(uuid) ?? new FakeCharacteristic();
    this.characteristics.set(uuid, existing);
    return existing;
  }

  /** Sends a notification on every characteristic; only the subscribed one is listened to. */
  public notify(...bytes: number[]): void {
    for (const characteristic of this.characteristics.values()) {
      characteristic.notify(...bytes);
    }
  }
}

describe("BluetoothMotionSensor", () => {
  let device: FakeBluetoothDevice;
  let requestDevice: ReturnType<typeof vi.fn>;
  let onUnexpectedDisconnect: ReturnType<typeof vi.fn<() => void>>;
  let sensor: BluetoothMotionSensor;

  beforeEach(async () => {
    vi.useFakeTimers();
    device = new FakeBluetoothDevice();
    requestDevice = vi.fn(() => Promise.resolve(device));
    (globalThis.navigator as unknown as Record<string, unknown>)["bluetooth"] = { requestDevice: requestDevice };
    onUnexpectedDisconnect = vi.fn<() => void>();
    sensor = new BluetoothMotionSensor(onUnexpectedDisconnect);
    await sensor.connect();
  });

  afterEach(() => {
    vi.useRealTimers();
    Reflect.deleteProperty(globalThis.navigator, "bluetooth");
  });

  it("reads one echo time per request", async () => {
    expect(sensor.isConnected).toBe(true);
    const read = sensor.readEchoTime();
    await vi.advanceTimersByTimeAsync(30);
    device.notify(0xc0, 0x00, READ_ONE_SAMPLE, 0xe8, 0x03);
    await expect(read).resolves.toBe(1000);
  });

  it("gives up on a silent sensor soon enough to cost a gap, not the run", async () => {
    const outcome = expect(sensor.readEchoTime()).rejects.toThrow("Timed out");
    await vi.advanceTimersByTimeAsync(500);
    await outcome;
    // The next read is not blocked by the one that failed.
    const next = sensor.readEchoTime();
    await vi.advanceTimersByTimeAsync(0);
    device.notify(0xc0, 0x00, READ_ONE_SAMPLE, 0xe8, 0x03);
    await expect(next).resolves.toBe(1000);
  });

  it("reports a dropped link, but not one it closed itself", async () => {
    await sensor.disconnect();
    expect(device.gatt.connected).toBe(false);
    expect(onUnexpectedDisconnect).not.toHaveBeenCalled();

    await sensor.connect();
    device.gatt.disconnect();
    expect(onUnexpectedDisconnect).toHaveBeenCalledOnce();
    expect(sensor.isConnected).toBe(false);
  });

  it("treats a dismissed picker as a choice, not a failure", async () => {
    requestDevice.mockRejectedValueOnce(Object.assign(new Error("dismissed"), { name: "NotFoundError" }));
    await expect(new BluetoothMotionSensor(onUnexpectedDisconnect).connect()).rejects.toBeInstanceOf(
      DeviceSelectionCancelled,
    );
  });
});
