import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { DeviceSeen, LinkInfo, Transport, Unlisten, WriteOptions, WriteReport } from "./types";

export class TauriBleTransport implements Transport {
  startScan(): Promise<void> {
    return invoke("ble_start_scan");
  }

  stopScan(): Promise<void> {
    return invoke("ble_stop_scan");
  }

  connect(id: string): Promise<LinkInfo> {
    return invoke("ble_connect", { id });
  }

  disconnect(): Promise<void> {
    return invoke("ble_disconnect");
  }

  write(bytes: Uint8Array, options: WriteOptions = {}): Promise<WriteReport> {
    return invoke("ble_write", {
      bytes: Array.from(bytes),
      chunkSize: options.chunkSize ?? null,
      chunkDelayMs: options.chunkDelayMs ?? null,
    });
  }

  onDevice(cb: (device: DeviceSeen) => void): Promise<Unlisten> {
    return listen<DeviceSeen>("ble:device", (e) => cb(e.payload));
  }

  onData(cb: (bytes: Uint8Array) => void): Promise<Unlisten> {
    return listen<{ bytes: number[] }>("ble:data", (e) => cb(Uint8Array.from(e.payload.bytes)));
  }

  onDisconnected(cb: (id: string) => void): Promise<Unlisten> {
    return listen<{ id: string }>("ble:disconnected", (e) => cb(e.payload.id));
  }
}
