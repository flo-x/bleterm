import type { KeyValueStorage } from "./storage";

/** Browser storage key of the `/raw` setting. */
export const RAW_TRAFFIC_KEY = "bleterm.raw";

/** Browser storage key of the "compress uploads" setting. */
export const COMPRESS_UPLOADS_KEY = "bleterm.compress";

/** One on/off setting kept in browser storage. Storage that is missing, blocked or unreadable gives the fallback. */
export class FlagStore {
  constructor(
    private readonly storage: KeyValueStorage,
    private readonly key: string,
    private readonly fallback = false,
  ) {}

  load(): boolean {
    try {
      const value = this.storage.getItem(this.key);
      return value === "1" ? true : value === "0" ? false : this.fallback;
    } catch {
      return this.fallback;
    }
  }

  save(on: boolean): void {
    try {
      this.storage.setItem(this.key, on ? "1" : "0");
    } catch {
      // Storage full or unavailable: the setting just lasts for this run.
    }
  }
}
