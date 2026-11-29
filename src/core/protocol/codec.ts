/**
 * DashIO message encoding and decoding.
 * Message = "\t" Device_ID "\t" Message_Type "\t" Identifier "\t" Data... "\n"
 */

export const FIELD_SEP = "\t";
export const END = "\n";

/** Maximum size of a command argument, in UTF-8 bytes. */
export const MAX_ARG_BYTES = 1024;

export interface DashMessage {
  /** Empty when the message has no device ID (e.g. "\tWHO\n"). */
  deviceId: string;
  type: string;
  /** The identifier (usually a control ID) followed by the data fields. */
  fields: string[];
}

const encoder = new TextEncoder();

export function utf8Length(value: string): number {
  return encoder.encode(value).length;
}

/** Tabs and line breaks are field and message delimiters, so they cannot appear inside a field. */
export function sanitizeField(value: string): string {
  return value.replace(/[\t\r\n]/g, " ");
}

export function encodeMessage(deviceId: string | null, type: string, fields: string[] = []): string {
  const parts = deviceId ? [deviceId, type, ...fields] : [type, ...fields];
  return FIELD_SEP + parts.map(sanitizeField).join(FIELD_SEP) + END;
}

export function parseLine(line: string): DashMessage | null {
  const parts = line.replace(/\r$/, "").split(FIELD_SEP);
  if (parts[0] === "") parts.shift();
  if (parts.length === 0 || parts[0] === "") return null;
  if (parts.length === 1) return { deviceId: "", type: parts[0], fields: [] };
  return { deviceId: parts[0], type: parts[1], fields: parts.slice(2) };
}

export const msg = {
  who: () => encodeMessage(null, "WHO"),
  connect: (deviceId: string) => encodeMessage(deviceId, "CONNECT"),
  status: (deviceId: string) => encodeMessage(deviceId, "STATUS"),
  selector: (deviceId: string, controlId: string, index: number) =>
    encodeMessage(deviceId, "SLCTR", [controlId, String(index)]),
  /** A text message; without `text` it has no argument at all, which is not the same as an empty one. */
  text: (deviceId: string, controlId: string, text?: string) =>
    encodeMessage(deviceId, "TEXT", text === undefined ? [controlId] : [controlId, text]),
  button: (deviceId: string, controlId: string) => encodeMessage(deviceId, "BTTN", [controlId]),
};

export interface FirmwareCapabilities {
  /** Firmware version; non-null means the firmware accepts the CMDLN text control. */
  fwVer: string | null;
  hasSetLayout: boolean;
  /**
   * The compressions the firmware accepts for file uploads, as sent in `CMDSFS` (`U`, `T10`, ...); null
   * when the firmware does not report any (an older one).
   */
  fileCompression: string[] | null;
  /** Every key as received, including ones not interpreted yet. */
  raw: Record<string, unknown>;
}

/** Parses the JSON value of the FW_CAP text control; null when it is not a JSON object. */
export function parseFirmwareCapabilities(json: string): FirmwareCapabilities | null {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return null;
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const caps = raw as Record<string, unknown>;
  return {
    fwVer: caps.fw_ver == null ? null : String(caps.fw_ver),
    hasSetLayout: caps.hasSetLayout === true || Number(caps.hasSetLayout) === 1,
    fileCompression: Array.isArray(caps.fileCompression)
      ? caps.fileCompression.filter((c): c is string => typeof c === "string")
      : null,
    raw: caps,
  };
}

export interface WhoReply {
  deviceId: string;
  deviceType: string;
  deviceName: string;
  configRev: number;
}

export function asWho(m: DashMessage): WhoReply | null {
  if (m.type !== "WHO" || !m.deviceId) return null;
  const [deviceType = "", deviceName = "", rev] = m.fields;
  return { deviceId: m.deviceId, deviceType, deviceName, configRev: Number(rev ?? 0) || 0 };
}

export interface SelectorUpdate {
  controlId: string;
  /** Null when the device sent a non-numeric index (e.g. "nan"). */
  index: number | null;
  /** Null when the message carries no items, meaning the existing items are unchanged. */
  items: string[] | null;
}

export function asSelector(m: DashMessage): SelectorUpdate | null {
  if (m.type !== "SLCTR" || m.fields.length < 2) return null;
  const [controlId, indexStr, ...items] = m.fields;
  const index = /^-?\d+$/.test(indexStr) ? Number(indexStr) : null;
  return { controlId, index, items: items.length > 0 ? items : null };
}

export interface EventLogEntry {
  color: string;
  lines: string[];
}

/** Decodes both the short format (time, color, lines...) and the long format (dashboard ID, JSON events...). */
export function asEventLog(m: DashMessage): { controlId: string; entries: EventLogEntry[] } | null {
  if (m.type !== "LOG" || m.fields.length < 1) return null;
  const [controlId, ...data] = m.fields;
  if (data.length >= 2 && data[1].trimStart().startsWith("{")) {
    const entries = data.slice(1).map(parseJsonEvent);
    return { controlId, entries };
  }
  const [, color = "", ...lines] = data;
  if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  return { controlId, entries: lines.length > 0 || color ? [{ color, lines }] : [] };
}

function parseJsonEvent(json: string): EventLogEntry {
  try {
    const event = JSON.parse(json) as { color?: unknown; lines?: unknown };
    const lines = Array.isArray(event.lines) ? event.lines.map(String) : [];
    return { color: typeof event.color === "string" ? event.color : "", lines };
  } catch {
    return { color: "", lines: [json] };
  }
}
