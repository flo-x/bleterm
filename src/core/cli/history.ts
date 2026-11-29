import type { KeyValueStorage } from "../persist/storage";

export const HISTORY_KEY = "bleterm.history";
export const HISTORY_MAX = 2000;

/**
 * Shell-style input history: Up/Down navigation that keeps the line being typed as a draft.
 *
 * With a storage the history survives restarts. Every new line is merged into the stored list
 * rather than overwriting it, so several open pages add to one history instead of erasing each
 * other's lines; a page still walks the list it loaded plus its own lines. Storage that is
 * missing, full or corrupted just means the history is not kept.
 */
export class History {
  private entries: string[];
  private index: number;
  private draft = "";

  constructor(
    private readonly max = HISTORY_MAX,
    private readonly storage?: KeyValueStorage,
    private readonly key = HISTORY_KEY,
  ) {
    this.entries = this.read().slice(-max);
    this.index = this.entries.length;
  }

  get all(): readonly string[] {
    return this.entries;
  }

  push(line: string): void {
    if (line.trim() && this.entries[this.entries.length - 1] !== line) {
      this.entries.push(line);
      if (this.entries.length > this.max) this.entries.shift();
      this.persist(line);
    }
    this.index = this.entries.length;
    this.draft = "";
  }

  /** Forgets every line, here and in the storage. Other open pages keep the lines they already loaded. */
  clear(): void {
    this.entries = [];
    this.index = 0;
    this.draft = "";
    try {
      this.storage?.removeItem(this.key);
    } catch {
      // Nothing more to do: the in-memory history is already empty.
    }
  }

  previous(current: string): string {
    if (this.index === this.entries.length) this.draft = current;
    if (this.index > 0) this.index--;
    return this.entries[this.index] ?? current;
  }

  next(current: string): string {
    if (this.index >= this.entries.length) return current;
    this.index++;
    return this.index === this.entries.length ? this.draft : this.entries[this.index];
  }

  private read(): string[] {
    if (!this.storage) return [];
    try {
      const raw = this.storage.getItem(this.key);
      const value: unknown = raw ? JSON.parse(raw) : [];
      return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string" && v.trim() !== "") : [];
    } catch {
      return [];
    }
  }

  /** Adds `line` to the stored list as it is now, which may hold lines from other pages. */
  private persist(line: string): void {
    if (!this.storage) return;
    const stored = this.read();
    if (stored[stored.length - 1] !== line) stored.push(line);
    try {
      this.storage.setItem(this.key, JSON.stringify(stored.slice(-this.max)));
    } catch {
      // Storage full or unavailable: the line is kept for this page only.
    }
  }
}
