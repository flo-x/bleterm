/**
 * Where uploads get their files from. A page cannot read a file again from a plain file input (it
 * learns no path, and the browser refuses a file that changed after it was chosen), so each build
 * has its own way, behind this interface: the desktop app keeps the file's path, the web build
 * keeps a file handle of the File System Access API; a browser without it falls back to choosing
 * the file again.
 */

/** What is stored to find a file again: a path (desktop) or the id of a stored file handle (web). */
export type FileRef = { kind: "path"; path: string } | { kind: "handle"; id: string };

export interface LoadedFile {
  name: string;
  bytes: Uint8Array;
}

/**
 * Why a file could not be read: `missing` (it no longer exists or was moved), `denied` (no permission
 * to read it), `forgotten` (the browser no longer holds the stored handle), `unreadable` (anything else).
 */
export type FileReadFailure = "missing" | "denied" | "forgotten" | "unreadable";

export class FileReadError extends Error {
  constructor(
    readonly reason: FileReadFailure,
    message: string,
  ) {
    super(message);
    this.name = "FileReadError";
  }
}

/** A file the user just chose. */
export interface PickedFile {
  name: string;
  size: number;
  /** How to find the file again later; null when this browser cannot. */
  ref: FileRef | null;
  /** Reads the file's current contents from disk, which may differ from what was chosen. */
  read(): Promise<LoadedFile>;
}

/** How the file dialog is set up. */
export interface PickOptions {
  /** Only files with these extensions (without the dot, e.g. `["bin"]`) can be chosen. */
  extensions?: readonly string[];
  /** What the filter is called in the dialog, e.g. "Firmware image". */
  description?: string;
}

export interface FileSource {
  /** Whether a file can be found again later, that is, whether `pick` returns references. */
  readonly canReopen: boolean;
  /** Shows the system's file dialog; null when the user cancelled it. */
  pick(options?: PickOptions): Promise<PickedFile | null>;
  /** Reads a file again from disk, with its current name and contents. Throws `FileReadError`. */
  read(ref: FileRef): Promise<LoadedFile>;
  /** Forgets whatever is stored for files that are not in `refs` (stored handles, in the web build). */
  retain(refs: readonly FileRef[]): Promise<void>;
}

/** A stored reference, or null when `value` is not a valid one. */
export function parseFileRef(value: unknown): FileRef | null {
  if (typeof value !== "object" || value === null) return null;
  const v = value as Record<string, unknown>;
  if (v.kind === "path" && typeof v.path === "string" && v.path !== "") return { kind: "path", path: v.path };
  if (v.kind === "handle" && typeof v.id === "string" && v.id !== "") return { kind: "handle", id: v.id };
  return null;
}
