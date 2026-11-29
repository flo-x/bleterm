export type Unlisten = () => void;

/** Pause between BLE write chunks. 2 ms was enough on an ESP32 at MTU 253; 10 ms leaves margin for slower firmware. */
export const DEFAULT_CHUNK_DELAY_MS = 10;

export interface DeviceSeen {
  id: string;
  name: string;
  rssi: number | null;
  dashioService: boolean;
}

export interface LinkInfo {
  id: string;
  name: string;
  mtu: number;
  maxWrite: number;
  writeWithResponse: boolean;
  notifyUuid: string;
  writeUuid: string;
  properties: string;
}

export interface WriteOptions {
  /** Bytes per BLE write; defaults to (and is capped at) the link's maximum write size. */
  chunkSize?: number;
  /** Pause between chunks, giving the device time to drain its receive buffer. */
  chunkDelayMs?: number;
}

export interface WriteReport {
  bytes: number;
  chunks: number;
  chunkSize: number;
  elapsedMs: number;
}

/** Byte-level link to one device. Implemented by the Tauri BLE bridge and, later, a simulator. */
export interface Transport {
  startScan(): Promise<void>;
  stopScan(): Promise<void>;
  connect(id: string): Promise<LinkInfo>;
  disconnect(): Promise<void>;
  write(bytes: Uint8Array, options?: WriteOptions): Promise<WriteReport>;
  onDevice(cb: (device: DeviceSeen) => void): Promise<Unlisten>;
  onData(cb: (bytes: Uint8Array) => void): Promise<Unlisten>;
  onDisconnected(cb: (id: string) => void): Promise<Unlisten>;
}
