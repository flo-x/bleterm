/**
 * Wire protocol between the browser (`WebSocketTransport`) and `bleterm-server`.
 *
 * It mirrors the `Transport` interface, which is also what the Tauri commands and events
 * mirror. Control traffic is JSON in text frames; BLE bytes travel in binary frames, so
 * they are neither base64-encoded nor wrapped in JSON. See docs/PROTOCOL.md.
 */
import type { DeviceSeen, LinkInfo, WriteReport } from "./types";

/** Bumped on any incompatible change; the server announces its version in `hello`. */
export const PROTOCOL_VERSION = 1;

/** Path the server listens on, when the page and the server share an origin. */
export const DEFAULT_WS_PATH = "/ws";

/** Requests without a payload and with JSON arguments (client → server, text frames). */
export type Request =
  | { id: number; method: "startScan" }
  | { id: number; method: "stopScan" }
  | { id: number; method: "connect"; params: { id: string } }
  | { id: number; method: "disconnect" };

/** A request before the transport assigns its `id`. */
export type RequestBody = Request extends infer R ? (R extends Request ? Omit<R, "id"> : never) : never;

/** Reply to a request, by `id` (server → client, text frame). A `write` reply carries a `WriteReport`. */
export type Response =
  | { id: number; ok: true; result?: LinkInfo | WriteReport | null }
  | { id: number; ok: false; error: string };

/** Another client holds the device. `since` is Unix milliseconds; `peer` is for display only. */
export interface BusyInfo {
  peer: string;
  since: number;
}

/** Unsolicited messages (server → client, text frames). BLE data uses binary frames instead. */
export type ServerEvent =
  | { event: "hello"; data: { protocol: number; server?: string } }
  | { event: "busy"; data: BusyInfo }
  | { event: "replaced"; data: { by: string } }
  | { event: "device"; data: DeviceSeen }
  | { event: "disconnected"; data: { id: string } };

/** Sent by a client that received `busy`, to take the device from its current user (no reply: `hello` follows). */
export const TAKEOVER_MESSAGE = JSON.stringify({ method: "takeover" });

export type ServerMessage = Response | ServerEvent;

/** First byte of a binary frame. */
export const FRAME_WRITE = 0x01; // client → server
export const FRAME_DATA = 0x02; // server → client

/** `chunkDelayMs` value meaning "use the bridge default" (0 is a valid delay). */
export const DELAY_DEFAULT = 0xffffffff;

const WRITE_HEADER = 1 + 4 + 4 + 4;

export interface WriteFrame {
  requestId: number;
  /** 0 means: the link's maximum write size. */
  chunkSize: number;
  /** `DELAY_DEFAULT` means: the bridge default. */
  chunkDelayMs: number;
  bytes: Uint8Array;
}

/** `[0x01][requestId u32][chunkSize u32][chunkDelayMs u32][bytes...]`, integers big-endian. */
export function encodeWriteFrame(frame: WriteFrame): Uint8Array {
  const out = new Uint8Array(WRITE_HEADER + frame.bytes.length);
  const view = new DataView(out.buffer);
  out[0] = FRAME_WRITE;
  view.setUint32(1, frame.requestId);
  view.setUint32(5, frame.chunkSize);
  view.setUint32(9, frame.chunkDelayMs);
  out.set(frame.bytes, WRITE_HEADER);
  return out;
}

/** `[0x02][bytes...]`. */
export function encodeDataFrame(bytes: Uint8Array): Uint8Array {
  const out = new Uint8Array(1 + bytes.length);
  out[0] = FRAME_DATA;
  out.set(bytes, 1);
  return out;
}

export type BinaryFrame = ({ kind: "write" } & WriteFrame) | { kind: "data"; bytes: Uint8Array };

/** Throws on an unknown kind or a truncated header. */
export function decodeBinaryFrame(data: ArrayBuffer | Uint8Array): BinaryFrame {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  if (bytes.length === 0) throw new Error("empty binary frame");
  if (bytes[0] === FRAME_DATA) return { kind: "data", bytes: bytes.slice(1) };
  if (bytes[0] === FRAME_WRITE) {
    if (bytes.length < WRITE_HEADER) throw new Error("truncated write frame");
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    return {
      kind: "write",
      requestId: view.getUint32(1),
      chunkSize: view.getUint32(5),
      chunkDelayMs: view.getUint32(9),
      bytes: bytes.slice(WRITE_HEADER),
    };
  }
  throw new Error(`unknown binary frame kind 0x${bytes[0].toString(16)}`);
}

/** Parses a text frame from the server. Returns null for anything that is not a known message. */
export function parseServerMessage(text: string): ServerMessage | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null) return null;
  const v = value as Record<string, unknown>;
  if (typeof v.id === "number" && typeof v.ok === "boolean") {
    if (v.ok) return { id: v.id, ok: true, result: v.result as Extract<Response, { ok: true }>["result"] };
    return { id: v.id, ok: false, error: typeof v.error === "string" ? v.error : "request failed" };
  }
  if (
    v.event === "hello" ||
    v.event === "busy" ||
    v.event === "replaced" ||
    v.event === "device" ||
    v.event === "disconnected"
  ) {
    if (typeof v.data === "object" && v.data !== null) return v as unknown as ServerEvent;
  }
  return null;
}
