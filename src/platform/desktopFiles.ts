import { FileReadError, type FileRef, type FileSource, type LoadedFile, type PickOptions } from "../core/transfer/fileSource";

/** The calls of Tauri's dialog and fs plugins that are used; tests supply fakes. */
export interface DesktopFileDeps {
  /** The dialog plugin's `open` for one file: its path, or null when cancelled. */
  open(options: {
    multiple: false;
    directory: false;
    filters?: Array<{ name: string; extensions: string[] }>;
  }): Promise<string | null>;
  stat(path: string): Promise<{ size: number }>;
  readFile(path: string): Promise<Uint8Array>;
  exists(path: string): Promise<boolean>;
}

/** The last part of a path, whichever kind of separator it uses. */
export function baseName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

/**
 * Turns an error of the fs plugin into a failure. The plugin reports plain text that differs per
 * operating system, so whether the file exists is asked directly, and the text only decides
 * between "denied" and anything else.
 */
async function failure(path: string, e: unknown, deps: DesktopFileDeps): Promise<FileReadError> {
  const message = e instanceof Error ? e.message : String(e);
  if (!(await deps.exists(path).catch(() => true))) return new FileReadError("missing", message);
  if (/permission|denied|not allowed|forbidden path|os error (5|13)\b/i.test(message)) {
    return new FileReadError("denied", message);
  }
  return new FileReadError("unreadable", message);
}

export function createDesktopFileSource(deps: DesktopFileDeps): FileSource {
  async function read(ref: FileRef): Promise<LoadedFile> {
    if (ref.kind !== "path") throw new FileReadError("forgotten", "this is not a file path");
    try {
      return { name: baseName(ref.path), bytes: await deps.readFile(ref.path) };
    } catch (e) {
      throw await failure(ref.path, e, deps);
    }
  }
  return {
    canReopen: true,
    async pick(options?: PickOptions) {
      const extensions = options?.extensions ? [...options.extensions] : [];
      const path = await deps.open({
        multiple: false,
        directory: false,
        ...(extensions.length > 0
          ? { filters: [{ name: options?.description ?? extensions.map((e) => `*.${e}`).join(", "), extensions }] }
          : {}),
      });
      if (!path) return null;
      let size: number;
      try {
        size = (await deps.stat(path)).size;
      } catch (e) {
        throw await failure(path, e, deps);
      }
      const ref: FileRef = { kind: "path", path };
      return { name: baseName(path), size, ref, read: () => read(ref) };
    },
    read,
    async retain() {
      // Paths take no storage of their own; the persisted fs scope is managed by Tauri.
    },
  };
}
