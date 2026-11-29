import { describe, expect, it } from "vitest";
import type { KeyValueStorage } from "../persist/storage";
import { UPLOAD_HISTORY_KEY, UPLOAD_HISTORY_MAX, UploadHistoryStore, type UploadEntry } from "./uploadHistory";

function memory(): KeyValueStorage & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => void data.set(k, v),
    removeItem: (k) => void data.delete(k),
  };
}

const entry = (n: number, patch: Partial<UploadEntry> = {}): UploadEntry => ({
  id: String(n),
  time: 1_700_000_000_000 + n,
  fileName: `file${n}.bin`,
  target: `/file${n}.bin`,
  size: 1000 + n,
  status: "ok",
  message: "",
  ...patch,
});

const stored = (storage: ReturnType<typeof memory>) => JSON.parse(storage.data.get(UPLOAD_HISTORY_KEY) ?? "null");

describe("UploadHistoryStore", () => {
  it("lists newest first", () => {
    const h = new UploadHistoryStore(memory());
    h.add(entry(1));
    h.add(entry(2));
    expect(h.list().map((e) => e.id)).toEqual(["2", "1"]);
  });

  it("keeps entries across a new store on the same storage", () => {
    const storage = memory();
    const first = new UploadHistoryStore(storage);
    first.add(entry(1));
    first.add(entry(2, { status: "error", message: "flash full" }));
    const second = new UploadHistoryStore(storage);
    expect(second.list()).toEqual([entry(2, { status: "error", message: "flash full" }), entry(1)]);
  });

  it("updates an entry in place, in memory and in the storage", () => {
    const storage = memory();
    const h = new UploadHistoryStore(storage);
    h.add(entry(1, { status: "sending" }));
    h.update("1", { status: "ok", size: 5 });
    expect(h.list(). map((e) => [e.status, e.size])).toEqual([["ok", 5]]);
    expect(stored(storage)).toHaveLength(1);
    expect(stored(storage)[0]).toMatchObject({ status: "ok", size: 5 });
    h.update("nope", { status: "error" }); // unknown ids are ignored
    expect(h.list()).toHaveLength(1);
  });

  it("shows an entry left sending by a closed page as interrupted, but not the running one", () => {
    const storage = memory();
    new UploadHistoryStore(storage).add(entry(1, { status: "sending" }));
    const reopened = new UploadHistoryStore(storage);
    expect(reopened.list()[0].status).toBe("interrupted");
    expect(reopened.list("1")[0].status).toBe("sending");
  });

  it("keeps at most 200 entries, dropping the oldest", () => {
    expect(UPLOAD_HISTORY_MAX).toBe(200);
    const storage = memory();
    const h = new UploadHistoryStore(storage);
    for (let i = 1; i <= 205; i++) h.add(entry(i));
    expect(h.list()).toHaveLength(200);
    expect(h.list()[199].id).toBe("6");
    expect(stored(storage)).toHaveLength(200);
    expect(stored(storage)[0].id).toBe("6");
  });

  it("merges with entries another page added", () => {
    const storage = memory();
    const pageA = new UploadHistoryStore(storage);
    const pageB = new UploadHistoryStore(storage);
    pageA.add(entry(1));
    pageB.add(entry(2));
    pageA.add(entry(3));
    expect(stored(storage).map((e: UploadEntry) => e.id)).toEqual(["1", "2", "3"]);
  });

  it("clear forgets everything, in memory and in the storage", () => {
    const storage = memory();
    const h = new UploadHistoryStore(storage);
    h.add(entry(1));
    h.clear();
    expect(h.list()).toEqual([]);
    expect(storage.data.has(UPLOAD_HISTORY_KEY)).toBe(false);
  });

  it("clear can forget some entries and keep the others", () => {
    const storage = memory();
    const h = new UploadHistoryStore(storage);
    h.add(entry(1));
    h.add(entry(2, { origin: "firmware" }));
    h.add(entry(3));
    h.clear((e) => e.origin === "firmware");
    expect(h.list().map((e) => e.id)).toEqual(["3", "1"]);
    expect(stored(storage).map((e: UploadEntry) => e.id)).toEqual(["1", "3"]);
    h.clear((e) => e.origin !== "firmware");
    expect(h.list()).toEqual([]);
    expect(storage.data.has(UPLOAD_HISTORY_KEY)).toBe(false);
  });

  it("works in memory without storage", () => {
    const h = new UploadHistoryStore();
    h.add(entry(1));
    h.update("1", { status: "error" });
    expect(h.list()[0].status).toBe("error");
  });

  it("ignores corrupted storage and invalid entries", () => {
    for (const bad of ["not json", "{}", "42", "null"]) {
      const storage = memory();
      storage.data.set(UPLOAD_HISTORY_KEY, bad);
      const h = new UploadHistoryStore(storage);
      expect(h.list(), bad).toEqual([]);
      h.add(entry(1));
      expect(stored(storage)).toHaveLength(1);
    }
    const storage = memory();
    storage.data.set(UPLOAD_HISTORY_KEY, JSON.stringify([entry(1), { id: "x" }, { ...entry(2), status: "weird" }, 5]));
    expect(new UploadHistoryStore(storage).list().map((e) => e.id)).toEqual(["1"]);
  });

  it("keeps working when the storage throws", () => {
    const broken: KeyValueStorage = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("full");
      },
      removeItem: () => {
        throw new Error("denied");
      },
    };
    const h = new UploadHistoryStore(broken);
    expect(() => h.add(entry(1))).not.toThrow();
    expect(() => h.clear()).not.toThrow();
    h.add(entry(2));
    expect(h.list()).toHaveLength(1);
  });

  it("keeps the reference to the file with the entry, for both kinds", () => {
    const storage = memory();
    const h = new UploadHistoryStore(storage);
    h.add(entry(1, { fileRef: { kind: "path", path: "/home/me/fw.bin" } }));
    h.add(entry(2, { fileRef: { kind: "handle", id: "abc" } }));
    h.add(entry(3));
    const reopened = new UploadHistoryStore(storage).list();
    expect(reopened.map((e) => e.fileRef)).toEqual([undefined, { kind: "handle", id: "abc" }, { kind: "path", path: "/home/me/fw.bin" }]);
  });

  it("keeps the origin of an upload, and drops an invalid one", () => {
    const storage = memory();
    const h = new UploadHistoryStore(storage);
    h.add(entry(1, { origin: "layout" }));
    h.add(entry(2));
    expect(new UploadHistoryStore(storage).list().map((e) => e.origin)).toEqual([undefined, "layout"]);
    storage.data.set(UPLOAD_HISTORY_KEY, JSON.stringify([{ ...entry(3), origin: 5 }, { ...entry(4), origin: "" }]));
    expect(new UploadHistoryStore(storage).list().map((e) => e.origin)).toEqual([undefined, undefined]);
  });

  it("drops an invalid reference but keeps the entry", () => {
    const storage = memory();
    storage.data.set(
      UPLOAD_HISTORY_KEY,
      JSON.stringify([
        { ...entry(1), fileRef: { kind: "path" } },
        { ...entry(2), fileRef: "nonsense" },
        { ...entry(3), fileRef: { kind: "handle", id: "" } },
        { ...entry(4), fileRef: { kind: "path", path: "/ok", extra: 1 } },
      ]),
    );
    const list = new UploadHistoryStore(storage).list().reverse();
    expect(list.map((e) => e.id)).toEqual(["1", "2", "3", "4"]);
    expect(list.map((e) => e.fileRef)).toEqual([undefined, undefined, undefined, { kind: "path", path: "/ok" }]);
  });
});

describe("UploadHistoryStore: duration and bytes transferred", () => {
  it("keeps them across a new store, and adds them by update when the upload ends", () => {
    const storage = memory();
    const first = new UploadHistoryStore(storage);
    first.add(entry(1, { status: "sending" }));
    first.update("1", { status: "ok", durationMs: 12_345, transferred: 1001 });
    expect(new UploadHistoryStore(storage).list()[0]).toMatchObject({ durationMs: 12_345, transferred: 1001 });
  });

  it("has none for an entry that never ended, or an old one stored without them", () => {
    const storage = memory();
    storage.setItem(UPLOAD_HISTORY_KEY, JSON.stringify([entry(1)]));
    const e = new UploadHistoryStore(storage).list()[0];
    expect(e.durationMs).toBeUndefined();
    expect(e.transferred).toBeUndefined();
  });

  it("drops a value that is not a usable number, and keeps the entry", () => {
    const storage = memory();
    storage.setItem(
      UPLOAD_HISTORY_KEY,
      JSON.stringify([{ ...entry(1), durationMs: "fast", transferred: -5 }, { ...entry(2), durationMs: 500, transferred: 10 }]),
    );
    const list = new UploadHistoryStore(storage).list();
    expect(list.map((e) => e.id)).toEqual(["2", "1"]);
    expect(list[1].durationMs).toBeUndefined();
    expect(list[1].transferred).toBeUndefined();
    expect(list[0]).toMatchObject({ durationMs: 500, transferred: 10 });
  });
});

