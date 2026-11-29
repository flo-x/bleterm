import type { KeyValueStorage } from "./storage";

/** The device the user last connected to, as remembered between runs. */
export interface LastDevice {
  /** Platform BLE identifier: a per-host UUID on macOS, the MAC address on Windows and Linux. */
  id: string;
  /** Advertised name, for messages. */
  name: string;
  /** DashIO `Device_ID` from the `WHO` reply. */
  deviceId: string;
}

export const LAST_DEVICE_KEY = "bleterm.lastDevice";

/**
 * Keeps the last device in browser storage. In the web build the identifier is one the
 * server's Bluetooth stack reported, so the value is only meaningful in the browser that
 * used that server; a different server simply never finds the device and nothing is proposed.
 * Storage that is missing, full or corrupted is treated as "nothing remembered".
 */
export class LastDeviceStore {
  constructor(
    private readonly storage: KeyValueStorage,
    private readonly key: string = LAST_DEVICE_KEY,
  ) {}

  load(): LastDevice | null {
    try {
      const raw = this.storage.getItem(this.key);
      if (!raw) return null;
      const value: unknown = JSON.parse(raw);
      if (typeof value !== "object" || value === null) return null;
      const { id, name, deviceId } = value as Record<string, unknown>;
      if (typeof id !== "string" || !id || typeof name !== "string" || typeof deviceId !== "string") return null;
      return { id, name, deviceId };
    } catch {
      return null;
    }
  }

  save(device: LastDevice): void {
    try {
      this.storage.setItem(this.key, JSON.stringify(device));
    } catch {
      // Storage unavailable or full: the device is just not remembered.
    }
  }

  clear(): void {
    try {
      this.storage.removeItem(this.key);
    } catch {
      // Nothing to do.
    }
  }
}
