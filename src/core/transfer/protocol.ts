/**
 * Messages of the device's file-receive protocol, all `TEXT` messages whose payload fields are
 * separated by `;`. See docs/FILETRANSFER.md.
 */
import { utf8Length } from "../protocol/codec";
import { formatCrc32 } from "./crc32";

/** Files larger than this are refused: the whole file is held in memory and checksummed up front. */
export const MAX_UPLOAD_BYTES = 16 * 1024 * 1024;

/** Longest target file name, in UTF-8 bytes (the device may still refuse shorter ones). */
export const MAX_TARGET_BYTES = 255;

export type DeviceTransferStatus = "IDLE" | "ACTIVE" | "OK" | "ERROR" | "ABORTED";

const STATUSES: readonly string[] = ["IDLE", "ACTIVE", "OK", "ERROR", "ABORTED"];

/** `CMDSFQ <status>;<token>;<device filename>;<size received>;<message>` from the device. */
export interface FileStatus {
  status: DeviceTransferStatus;
  token: string;
  filename: string;
  /** Bytes the device has stored; null when the field is missing or not a number. */
  sizeReceived: number | null;
  message: string;
}

/** `CMDSFB <token>;<offset>;<max>` from the device: it wants the data at `offset`. */
export interface BlockRequest {
  token: string;
  offset: number;
  /** Longest base64 text the device accepts in the answer. */
  max: number;
}

/**
 * How the bytes of an upload are encoded. `none` is the file as it is; `tamp` is the file compressed
 * with tamp (a stream with tamp's own header), using a window of 2^`window` bytes, and
 * `uncompressedSize` is the size of the file the device must end up with.
 */
export type Compression = { kind: "none" } | { kind: "tamp"; window: number; uncompressedSize: number };

/** The compression field of `CMDSFS`: `U`, or `T<window>-<uncompressed size>` (window in bits, 8 to 15). */
export function encodeCompression(compression: Compression): string {
  return compression.kind === "tamp" ? `T${compression.window}-${compression.uncompressedSize}` : "U";
}

/** The compression a `CMDSFS` field stands for, or null when it is not a valid one. */
export function parseCompression(field: string): Compression | null {
  if (field === "U") return { kind: "none" };
  const m = /^T(\d{1,2})-(\d+)$/.exec(field);
  if (!m) return null;
  const window = Number(m[1]);
  if (window < 8 || window > 15) return null;
  return { kind: "tamp", window, uncompressedSize: Number(m[2]) };
}

/**
 * The payload of `CMDSFS`: `<filename>;<token>;<compression>;<size>;<crc32>`. `size` is the number of
 * bytes that will be sent (the compressed size when compressed), the offsets of the block requests count
 * those bytes, and `crc32` is the CRC of the file after decompression, which the device checks.
 */
export function encodeStart(filename: string, token: string, compression: Compression, size: number, crc: number): string {
  return `${filename};${token};${encodeCompression(compression)};${size};${formatCrc32(crc)}`;
}

/** The payload of `CMDSFB` from the app: `<token>;<offset>;<data base64 encoded>`. */
export function encodeBlock(token: string, offset: number, data: Uint8Array): string {
  return `${token};${offset};${toBase64(data)}`;
}

/** The payload of `CMDSFA`: the token of the transfer to abort. */
export function encodeAbort(token: string): string {
  return token;
}

/** Splits only on the first `count` separators, so the last field keeps any `;` it contains. */
function splitFirst(value: string, count: number): string[] {
  const parts: string[] = [];
  let rest = value;
  for (let i = 0; i < count; i++) {
    const at = rest.indexOf(";");
    if (at < 0) break;
    parts.push(rest.slice(0, at));
    rest = rest.slice(at + 1);
  }
  parts.push(rest);
  return parts;
}

const DECIMAL = /^\d+$/;

/** Parses a `CMDSFQ` payload; null when the status is not one of the five known words. */
export function parseStatus(value: string): FileStatus | null {
  const [status, token = "", filename = "", received = "", message = ""] = splitFirst(value, 4);
  if (!STATUSES.includes(status)) return null;
  return {
    status: status as DeviceTransferStatus,
    token,
    filename,
    sizeReceived: DECIMAL.test(received.trim()) ? Number(received.trim()) : null,
    message,
  };
}

/** Parses a `CMDSFB` payload sent by the device; null when it is not `<token>;<offset>;<max>`. */
export function parseBlockRequest(value: string): BlockRequest | null {
  const [token, offset, max] = value.split(";");
  if (!token || offset === undefined || max === undefined) return null;
  if (!DECIMAL.test(offset.trim()) || !DECIMAL.test(max.trim())) return null;
  return { token, offset: Number(offset.trim()), max: Number(max.trim()) };
}

/** Raw bytes that fit in `maxBase64Chars` of base64 text (4 characters carry 3 bytes). */
export function rawBytesForBase64(maxBase64Chars: number): number {
  return Math.floor(maxBase64Chars / 4) * 3;
}

/**
 * The target name the device is asked to create, or an explanation of what is wrong with it.
 * `;`, tabs and line breaks would corrupt the payload.
 */
export function validateTarget(name: string): string | null {
  if (!name.startsWith("/")) return "The target name must start with /";
  if (name.length < 2) return "The target name needs a file name after the /";
  if (/[;\t\r\n]/.test(name)) return "The target name must not contain ;, tabs or line breaks";
  if (utf8Length(name) > MAX_TARGET_BYTES) return `The target name is longer than ${MAX_TARGET_BYTES} bytes`;
  return null;
}

/** The name that makes the device take the upload as a new firmware image instead of a file. */
export const OTA_TARGET = ":OTA";

/** `origin` of uploads started on the firmware tab. */
export const FIRMWARE_ORIGIN = "firmware";

/** What the uploader accepts as a target: a file name (see `validateTarget`) or `OTA_TARGET`. */
export function validateUploadTarget(name: string): string | null {
  return name === OTA_TARGET ? null : validateTarget(name);
}

/** `/` and the file's own name, with the characters a target name cannot hold replaced by `_`. */
export function defaultTarget(fileName: string): string {
  return `/${fileName.replace(/[;\t\r\n/\\]/g, "_")}`;
}

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/** Standard base64 with padding. */
export function toBase64(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i];
    const b = bytes[i + 1];
    const c = bytes[i + 2];
    out += B64[a >> 2] + B64[((a & 3) << 4) | ((b ?? 0) >> 4)];
    out += b === undefined ? "=" : B64[((b & 15) << 2) | ((c ?? 0) >> 6)];
    out += c === undefined ? "=" : B64[c & 63];
  }
  return out;
}

/** Whether `c` is a character of standard base-64 text: a letter, a digit, `+`, `/`, or the padding `=`. */
export function isBase64Char(c: string): boolean {
  return /^[A-Za-z0-9+/=]$/.test(c);
}

/**
 * What is wrong with `text` as standard base-64 (RFC 4648: the alphabet `A-Za-z0-9+/`, padded with `=` to a
 * multiple of 4 characters), in words for the screen, or null when it is valid. It is the same rule as
 * `fromBase64` applies, with the reason.
 */
export function base64Problem(text: string): string | null {
  if (text === "") return "there is nothing in it";
  const bad = [...text].findIndex((c) => !isBase64Char(c));
  if (bad >= 0) return `the character “${[...text][bad]}” is not a base-64 character`;
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(text)) return "the padding (=) may only come at the end, and at most twice";
  if (text.length % 4 !== 0) return `its length (${text.length} characters) is not a multiple of 4`;
  return null;
}

/** Inverse of `toBase64`; null when the text is not valid base64 (used by the simulated device). */
export function fromBase64(text: string): Uint8Array | null {
  if (text.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(text)) return null;
  const pad = text.endsWith("==") ? 2 : text.endsWith("=") ? 1 : 0;
  const out = new Uint8Array((text.length / 4) * 3 - pad);
  let o = 0;
  for (let i = 0; i < text.length; i += 4) {
    const n = [0, 1, 2, 3].map((k) => (text[i + k] === "=" ? 0 : B64.indexOf(text[i + k])));
    const triple = (n[0] << 18) | (n[1] << 12) | (n[2] << 6) | n[3];
    if (o < out.length) out[o++] = (triple >> 16) & 255;
    if (o < out.length) out[o++] = (triple >> 8) & 255;
    if (o < out.length) out[o++] = triple & 255;
  }
  return out;
}

/** What the raw-traffic view shows in place of the data of a block sent to the device. */
export const BLOCK_DATA_PLACEHOLDER = "<data>";

/**
 * For the terminal's raw-traffic view: a `CMDSFB` message sent to the device carries file data,
 * which would fill the screen, so the data field is replaced by `<data>`; the token and offset
 * stay. Only for lines sent by the app: a `CMDSFB` from the device is a request
 * (`token;offset;max`), which is shown as it is, and so is every other message.
 */
export function hideBlockData(line: string): string {
  return line.replace(/(\tTEXT\tCMDSFB\t[^;\t]*;[^;\t]*;)[^\t]*/, `$1${BLOCK_DATA_PLACEHOLDER}`);
}
