import { encodeMessage } from "../protocol/codec";

/** Largest custom message, in UTF-8 bytes including the delimiters. */
export const MAX_MESSAGE_BYTES = 1100;

/**
 * DashIO message types `/send` accepts. What follows the type is up to the user: no check is made
 * of how many fields a type takes, or whether a control ID is there.
 */
export const MESSAGE_TYPES: readonly string[] = [
  "WHO",
  "CONNECT",
  "STATUS",
  "BTTN",
  "MENU",
  "TEXT",
  "SLDR",
  "KNOB",
  "DIAL",
  "DIR",
  "CLR",
  "SLCTR",
];

/** Splits on spaces; a double-quoted field may contain spaces, with \" and \\ as escapes. */
export function tokenize(text: string): string[] {
  const tokens: string[] = [];
  let i = 0;
  while (i < text.length) {
    if (/\s/.test(text[i])) {
      i++;
    } else if (text[i] === '"') {
      let value = "";
      i++;
      for (;; i++) {
        if (i >= text.length) throw new Error("Unterminated quote");
        const c = text[i];
        if (c === "\\" && (text[i + 1] === '"' || text[i + 1] === "\\")) value += text[++i];
        else if (c === '"') break;
        else value += c;
      }
      i++;
      if (i < text.length && !/\s/.test(text[i])) throw new Error("A quoted field must be followed by a space");
      tokens.push(value);
    } else {
      let start = i;
      while (i < text.length && !/\s/.test(text[i])) i++;
      const word = text.slice(start, i);
      if (word.includes('"')) throw new Error("Put fields containing quotes inside double quotes");
      tokens.push(word);
    }
  }
  return tokens;
}

/**
 * Builds a custom message from `<TYPE> [fields...]`, or throws an Error. The fields are sent as
 * given, however many there are; only what would break the message framing is refused: an unknown
 * type, a tab or line break inside a field, a missing Device_ID, a message over the size limit.
 * An empty field is written with quotes (`""`).
 */
export function buildCustomMessage(text: string, deviceId: string | null): string {
  const [rawType, ...fields] = tokenize(text);
  if (!rawType) throw new Error("Usage: /send <TYPE> [fields...]  (quote fields containing spaces, \"\" is an empty field)");
  const type = rawType.toUpperCase();
  if (!MESSAGE_TYPES.includes(type)) throw new Error(`Unknown message type "${rawType}". Known: ${MESSAGE_TYPES.join(", ")}`);
  if (fields.some((f) => /[\t\r\n]/.test(f))) throw new Error("Fields cannot contain tabs or line breaks");
  if (type !== "WHO" && !deviceId) throw new Error("No Device_ID yet; connect first");
  const message = encodeMessage(type === "WHO" ? null : deviceId, type, fields);
  if (new TextEncoder().encode(message).length > MAX_MESSAGE_BYTES) {
    throw new Error(`Message is longer than ${MAX_MESSAGE_BYTES} bytes`);
  }
  return message;
}
