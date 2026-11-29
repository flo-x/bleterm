import { FileReadError, type FileRef, type FileSource, type LoadedFile } from "./fileSource";

/** What a history entry offers for sending the same file again. */
export interface RestartableEntry {
  fileName: string;
  size: number;
  fileRef?: FileRef;
}

export type RestartPlan =
  /** The file was read again from disk; `note` says so when its size is not what it was. */
  | { kind: "ready"; file: LoadedFile; ref: FileRef; note: string }
  /** The file cannot be found again by itself (the browser cannot): the user must choose it. */
  | { kind: "choose"; message: string }
  /** The upload must not start; `message` says why, in words for the screen. */
  | { kind: "failed"; message: string };

/** The wording for each reason a file could not be read. */
export function describeReadFailure(error: unknown, fileName: string): string {
  if (!(error instanceof FileReadError)) {
    return `${fileName} could not be read: ${error instanceof Error ? error.message : String(error)}`;
  }
  switch (error.reason) {
    case "missing":
      return `${fileName} no longer exists where it was (it was removed, moved or renamed). The upload was not started.`;
    case "denied":
      return `${fileName} cannot be read: permission was not given. The upload was not started; press the button again and allow it.`;
    case "forgotten":
      return `This browser no longer remembers where ${fileName} is (its stored data was cleared). Choose the file again.`;
    case "unreadable":
      return `${fileName} could not be read${error.message ? `: ${error.message}` : ""}. The upload was not started.`;
  }
}

/**
 * Reads the file of a past upload again, from disk, so that changes since then are picked up. It
 * never starts anything itself: the caller starts the upload from a `ready` plan, and shows
 * the message of a `failed` one on screen.
 */
export async function prepareRestart(entry: RestartableEntry, files: FileSource): Promise<RestartPlan> {
  const ref = entry.fileRef;
  if (!ref || !files.canReopen) {
    return {
      kind: "choose",
      message: `This browser cannot reopen files by itself: choose ${entry.fileName} again, then press Send.`,
    };
  }
  let file: LoadedFile;
  try {
    file = await files.read(ref);
  } catch (e) {
    return { kind: "failed", message: describeReadFailure(e, entry.fileName) };
  }
  const note =
    file.bytes.length === entry.size
      ? ""
      : `${file.name} has changed since the last upload: it was ${entry.size} bytes, it is now ${file.bytes.length} bytes.`;
  return { kind: "ready", file, ref, note };
}
