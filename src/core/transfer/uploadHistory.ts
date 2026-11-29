import type { KeyValueStorage } from "../persist/storage";
import { parseFileRef, type FileRef } from "./fileSource";

export const UPLOAD_HISTORY_KEY = "bleterm.uploads";
export const UPLOAD_HISTORY_MAX = 200;

/** `interrupted` is not stored by a running page: it is what an entry left `sending` by a closed page shows as. */
export type UploadStatus = "sending" | "ok" | "error" | "cancelled" | "interrupted";

/** One upload, as listed in the history. The file's contents are never kept. */
export interface UploadEntry {
  /** The upload's token. */
  id: string;
  /** When it started, ms since the epoch. */
  time: number;
  fileName: string;
  target: string;
  size: number;
  status: UploadStatus;
  /** The device's message on a failure, or a note; empty otherwise. */
  message: string;
  /** How to read the file again for "send again": its path (desktop) or a stored browser handle. */
  fileRef?: FileRef;
  /** How long the transfer took, ms, once it ended; absent while it runs and for an entry left by a closed page. */
  durationMs?: number;
  /** Bytes the device held when it ended (the whole file after a success): what the average speed is of. */
  transferred?: number;
  /** Bytes that were sent when the file was compressed (smaller than `size`); absent when it went as it is. */
  compressedSize?: number;
  /** Who started the upload, when it was not the upload tab (`layout`); such an upload cannot be re-sent from a file. */
  origin?: string;
}

const STATUSES: readonly string[] = ["sending", "ok", "error", "cancelled", "interrupted"];

/** The entry in `value`, or null when it is not a valid one. A reference that is invalid is dropped, not the entry. */
function parseEntry(value: unknown): UploadEntry | null {
  if (!valid(value)) return null;
  const ref = parseFileRef((value as { fileRef?: unknown }).fileRef);
  const origin = (value as { origin?: unknown }).origin;
  const { fileRef: _ref, origin: _origin, durationMs: _d, transferred: _t, compressedSize: _c, ...rest } = value as UploadEntry;
  const duration = (value as { durationMs?: unknown }).durationMs;
  const transferred = (value as { transferred?: unknown }).transferred;
  const compressed = (value as { compressedSize?: unknown }).compressedSize;
  return {
    ...rest,
    ...(typeof duration === "number" && Number.isFinite(duration) && duration >= 0 ? { durationMs: duration } : {}),
    ...(typeof transferred === "number" && Number.isFinite(transferred) && transferred >= 0 ? { transferred } : {}),
    ...(typeof compressed === "number" && Number.isFinite(compressed) && compressed >= 0
      ? { compressedSize: compressed }
      : {}),
    ...(ref ? { fileRef: ref } : {}),
    ...(typeof origin === "string" && origin !== "" ? { origin } : {}),
  };
}

function valid(value: unknown): value is UploadEntry {
  if (typeof value !== "object" || value === null) return false;
  const e = value as Record<string, unknown>;
  return (
    typeof e.id === "string" &&
    e.id !== "" &&
    typeof e.time === "number" &&
    typeof e.fileName === "string" &&
    typeof e.target === "string" &&
    typeof e.size === "number" &&
    typeof e.status === "string" &&
    STATUSES.includes(e.status) &&
    typeof e.message === "string"
  );
}

/**
 * The list of past uploads, newest first, kept in browser storage like the input history:
 * a change is merged into what is stored rather than overwriting it, so pages that are open
 * at the same time do not erase each other's entries. Without storage, or when it fails, the
 * list lives in memory only.
 */
export class UploadHistoryStore {
  private entries: UploadEntry[];

  constructor(
    private readonly storage?: KeyValueStorage,
    private readonly key = UPLOAD_HISTORY_KEY,
    private readonly max = UPLOAD_HISTORY_MAX,
  ) {
    this.entries = this.read().slice(-max);
  }

  /**
   * The entries, newest first. A `sending` entry other than `activeId` was left behind by a
   * page that closed during the upload, and shows as `interrupted`.
   */
  list(activeId?: string): UploadEntry[] {
    return this.entries
      .map((e) => (e.status === "sending" && e.id !== activeId ? { ...e, status: "interrupted" as const } : { ...e }))
      .reverse();
  }

  add(entry: UploadEntry): void {
    this.entries = [...this.entries.filter((e) => e.id !== entry.id), { ...entry }].slice(-this.max);
    this.persist(entry.id);
  }

  update(id: string, patch: Partial<Omit<UploadEntry, "id">>): void {
    const entry = this.entries.find((e) => e.id === id);
    if (!entry) return;
    Object.assign(entry, patch);
    this.persist(id);
  }

  /**
   * Forgets the entries for which `only` is true, or every entry without it, here and in the
   * storage. The rest stay: two tabs share one list.
   */
  clear(only?: (entry: UploadEntry) => boolean): void {
    this.entries = only ? this.entries.filter((e) => !only(e)) : [];
    if (!this.storage) return;
    try {
      const kept = only ? this.read().filter((e) => !only(e)) : [];
      if (kept.length === 0) this.storage.removeItem(this.key);
      else this.storage.setItem(this.key, JSON.stringify(kept));
    } catch {
      // The in-memory list is already cleared.
    }
  }

  private read(): UploadEntry[] {
    if (!this.storage) return [];
    try {
      const raw = this.storage.getItem(this.key);
      const value: unknown = raw ? JSON.parse(raw) : [];
      return Array.isArray(value) ? value.flatMap((v) => parseEntry(v) ?? []) : [];
    } catch {
      return [];
    }
  }

  /** Writes entry `id` into the stored list as it is now, which may hold other pages' entries. */
  private persist(id: string): void {
    if (!this.storage) return;
    const entry = this.entries.find((e) => e.id === id);
    if (!entry) return;
    const stored = this.read().filter((e) => e.id !== id);
    stored.push({ ...entry });
    stored.sort((a, b) => a.time - b.time);
    try {
      this.storage.setItem(this.key, JSON.stringify(stored.slice(-this.max)));
    } catch {
      // Storage full or unavailable: kept for this page only.
    }
  }
}
