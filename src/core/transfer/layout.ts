/**
 * The layout tab sends text the user typed as a file named `/DashLayout_<version>.txt`, through
 * the same uploader as any other file. This module only builds that file; it knows nothing of
 * the upload protocol.
 */
import { base64Problem, isBase64Char } from "./protocol";
import type { UploadFile } from "./uploader";

/** Marks uploads made from the layout tab, so that the history can tell them apart. */
export const LAYOUT_ORIGIN = "layout";

export const LAYOUT_VERSION_MAX = 5;

/** A version is a non-negative integer written with the digits 0 to 9, nothing else (no sign, no dot). */
const DIGIT = /[0-9]/;

/** `value` without the characters a version cannot contain, and cut to the longest version. */
export function sanitizeLayoutVersion(value: string): string {
  return [...value].filter((c) => DIGIT.test(c)).join("").slice(0, LAYOUT_VERSION_MAX);
}

/** What is wrong with a version, in words for the screen, or null when it is acceptable. */
export function validateLayoutVersion(version: string): string | null {
  if (version === "") return "Enter the layout version.";
  if (version.length > LAYOUT_VERSION_MAX) return `The version is at most ${LAYOUT_VERSION_MAX} characters.`;
  if (![...version].every((c) => DIGIT.test(c))) return "The version must be a non-negative integer: digits only.";
  return null;
}

/**
 * The version as the device expects it: a number, without leading zeros (`007` is `7`, `000` is `0`).
 * A version that is not made of digits is returned as it is; callers validate first.
 */
export function normalizeLayoutVersion(version: string): string {
  return /^[0-9]+$/.test(version) ? String(Number.parseInt(version, 10)) : version;
}

/** The file name, with the version as a number. */
export function layoutFileName(version: string): string {
  return `DashLayout_${normalizeLayoutVersion(version)}.txt`;
}

/** The name the file gets on the device. */
export function layoutTarget(version: string): string {
  return `/${layoutFileName(version)}`;
}

/** The given text as the file's contents, in UTF-8; for a layout, the text that `prepareLayout` produced. */
export function layoutFile(text: string, version: string): UploadFile {
  return { name: layoutFileName(version), bytes: new TextEncoder().encode(text) };
}

/** The device command that applies an uploaded layout; the user runs it in the terminal. */
export function layoutCommand(version: string): string {
  return `dashio layout ${normalizeLayoutVersion(version)}`;
}

/**
 * The version in the target name of a layout upload (`/DashLayout_<version>.txt`), or null for any other
 * name, including one with leading zeros, which the app no longer produces.
 */
export function layoutVersionFromTarget(target: string): string | null {
  const match = /^\/DashLayout_(0|[1-9][0-9]{0,4})\.txt$/.exec(target);
  return match ? match[1] : null;
}

/**
 * The reminder to show after an upload event: the command to run once a layout upload has succeeded,
 * cleared when the next layout upload starts, and left alone by every other event (progress, failures,
 * uploads from the Upload tab), so it is not lost before the user has run the command.
 */
export function nextReminder(
  current: string | null,
  job: { origin: string | null; state: string; target: string },
): string | null {
  if (job.origin !== LAYOUT_ORIGIN) return current;
  if (job.state === "starting") return null;
  if (job.state === "ok") {
    const version = layoutVersionFromTarget(job.target);
    return version ? layoutCommand(version) : current;
  }
  return current;
}

/** What is stripped from both ends of each line: spaces, tabs, carriage returns and double quotes, in any mix. */
const LINE_EDGES = /^[ \t\r"]+|[ \t\r"]+$/g;

/** What is removed everywhere once the lines are joined. */
const WHITESPACE = /[ \t\r\n]/g;

export type PreparedLayout = { ok: true; value: string } | { ok: false; problem: string };

/**
 * Turns what the user typed into what is sent to the device, or says why it cannot be sent:
 *
 * 1. each line loses the spaces, tabs and double quotes at its start and end;
 * 2. the lines are joined, and every space, tab, carriage return and line feed left is removed;
 * 3. the result must be base-64 text (see `base64Problem`).
 *
 * Nothing is sent unless all three steps succeed. The result is the text itself, one line without any
 * line break, which becomes the contents of the file as it is: it is not decoded.
 */
export function prepareLayout(input: string): PreparedLayout {
  const lines = input.split(/\r\n|\r|\n/).map((line) => line.replace(LINE_EDGES, "").replace(WHITESPACE, ""));
  const value = lines.join("");

  // Name the line of the first character that cannot be in base-64, which is what the user can act on.
  for (let i = 0; i < lines.length; i++) {
    const bad = [...lines[i]].find((c) => !isBase64Char(c));
    if (bad !== undefined) {
      return { ok: false, problem: `line ${i + 1} has the character “${bad}”, which is not a base-64 character` };
    }
  }
  const problem = base64Problem(value);
  return problem ? { ok: false, problem } : { ok: true, value };
}

