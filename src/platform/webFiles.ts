import {
  FileReadError,
  type FileRef,
  type FileSource,
  type LoadedFile,
  type PickedFile,
  type PickOptions,
} from "../core/transfer/fileSource";
import type { HandleStore } from "./handleStore";

/** The part of a `FileSystemFileHandle` that is used; tests supply fakes. */
export interface FileHandleLike {
  getFile(): Promise<File>;
  queryPermission?(descriptor: { mode: "read" }): Promise<string>;
  requestPermission?(descriptor: { mode: "read" }): Promise<string>;
}

export interface WebFileDeps {
  /** `window.showOpenFilePicker`, where the browser has it (Chrome, Edge); undefined elsewhere. */
  showOpenFilePicker?: (options: {
    multiple: boolean;
    types?: Array<{ description: string; accept: Record<string, string[]> }>;
    excludeAcceptAllOption?: boolean;
  }) => Promise<FileHandleLike[]>;
  /** Where handles are kept; null when the browser cannot keep them. */
  store: HandleStore | null;
  /** The fallback dialog: a plain file input. Resolves null when cancelled. */
  chooseWithInput: (accept?: string) => Promise<File | null>;
  newId?: () => string;
}

function errorName(e: unknown): string {
  return typeof e === "object" && e !== null && "name" in e ? String((e as { name: unknown }).name) : "";
}

/** The failure for an error of the file APIs, by the name of the exception. */
function failure(e: unknown): FileReadError {
  const name = errorName(e);
  const message = e instanceof Error ? e.message : String(e);
  if (name === "NotFoundError") return new FileReadError("missing", message);
  if (name === "NotAllowedError" || name === "SecurityError") return new FileReadError("denied", message);
  return new FileReadError("unreadable", message);
}

async function readFile(file: File): Promise<LoadedFile> {
  try {
    return { name: file.name, bytes: new Uint8Array(await file.arrayBuffer()) };
  } catch (e) {
    throw failure(e);
  }
}

/**
 * Reads the file behind a handle as it is now. After a restart the browser may ask the user again
 * for permission; that needs a click, which the "send again" button provides, so this asks first
 * thing and before anything slow.
 */
async function readHandle(handle: FileHandleLike): Promise<LoadedFile> {
  if (handle.queryPermission) {
    let state = await handle.queryPermission({ mode: "read" }).catch(() => "granted");
    if (state !== "granted" && handle.requestPermission) {
      state = await handle.requestPermission({ mode: "read" }).catch(() => "denied");
    }
    if (state !== "granted") throw new FileReadError("denied", "permission to read the file was refused");
  }
  let file: File;
  try {
    file = await handle.getFile(); // a new snapshot of the file as it is on disk now
  } catch (e) {
    throw failure(e);
  }
  return readFile(file);
}

export function createWebFileSource(deps: WebFileDeps): FileSource {
  const picker = deps.showOpenFilePicker;
  const canReopen = picker !== undefined && deps.store !== null;
  const newId = deps.newId ?? (() => globalThis.crypto.randomUUID());

  /** The extensions as the pickers want them: `.bin`. */
  function dotted(options?: PickOptions): string[] {
    return (options?.extensions ?? []).map((e) => `.${e.replace(/^\./, "")}`);
  }

  async function pickWithHandle(options?: PickOptions): Promise<PickedFile | null> {
    let handles: FileHandleLike[];
    const accept = dotted(options);
    try {
      handles = await picker!({
        multiple: false,
        ...(accept.length > 0
          ? {
              types: [{ description: options?.description ?? "Files", accept: { "application/octet-stream": accept } }],
              excludeAcceptAllOption: true,
            }
          : {}),
      });
    } catch (e) {
      if (errorName(e) === "AbortError") return null; // the user cancelled the dialog
      throw failure(e);
    }
    const handle = handles[0];
    if (!handle) return null;
    const file = await handle.getFile().catch((e) => {
      throw failure(e);
    });
    let ref: FileRef | null = null;
    if (deps.store) {
      const id = newId();
      try {
        await deps.store.put(id, handle);
        ref = { kind: "handle", id };
      } catch {
        ref = null; // the handle could not be kept: the file can be sent now but not reopened
      }
    }
    return { name: file.name, size: file.size, ref, read: () => readHandle(handle) };
  }

  async function pickWithInput(options?: PickOptions): Promise<PickedFile | null> {
    const file = await deps.chooseWithInput(dotted(options).join(",") || undefined);
    if (!file) return null;
    return { name: file.name, size: file.size, ref: null, read: () => readFile(file) };
  }

  return {
    canReopen,
    pick: (options) => (picker ? pickWithHandle(options) : pickWithInput(options)),
    async read(ref) {
      if (ref.kind !== "handle" || !deps.store) {
        throw new FileReadError("forgotten", "this browser holds no reference to the file");
      }
      const handle = (await deps.store.get(ref.id).catch(() => undefined)) as FileHandleLike | undefined;
      if (!handle) throw new FileReadError("forgotten", "the stored file handle is gone");
      return readHandle(handle);
    },
    async retain(refs) {
      if (!deps.store) return;
      const keep = new Set(refs.flatMap((r) => (r.kind === "handle" ? [r.id] : [])));
      try {
        for (const id of await deps.store.keys()) if (!keep.has(id)) await deps.store.delete(id);
      } catch {
        // Cleaning up is best effort.
      }
    },
  };
}

/** The fallback dialog: a plain `<input type="file">`, opened from the click that called it. */
export function chooseWithFileInput(accept?: string): Promise<File | null> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    if (accept) input.accept = accept;
    input.addEventListener("change", () => resolve(input.files?.[0] ?? null), { once: true });
    input.addEventListener("cancel", () => resolve(null), { once: true });
    input.click();
  });
}
