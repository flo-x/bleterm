import { describe, expect, it } from "vitest";
import type { KeyValueStorage } from "../persist/storage";
import { HISTORY_KEY, HISTORY_MAX, History } from "./history";

function memory(): KeyValueStorage & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => void data.set(k, v),
    removeItem: (k) => void data.delete(k),
  };
}

const stored = (storage: ReturnType<typeof memory>) => JSON.parse(storage.data.get(HISTORY_KEY) ?? "null");

describe("History", () => {
  it("walks back and forth and restores the draft", () => {
    const h = new History();
    h.push("one");
    h.push("two");
    expect(h.previous("dra")).toBe("two");
    expect(h.previous("two")).toBe("one");
    expect(h.previous("one")).toBe("one");
    expect(h.next("one")).toBe("two");
    expect(h.next("two")).toBe("dra");
    expect(h.next("dra")).toBe("dra");
  });

  it("skips blank lines and immediate duplicates, and caps its size", () => {
    const h = new History(2);
    h.push("a");
    h.push("a");
    h.push("  ");
    h.push("b");
    h.push("c");
    expect(h.all).toEqual(["b", "c"]);
  });

  it("keeps 2000 lines by default", () => {
    expect(HISTORY_MAX).toBe(2000);
    const storage = memory();
    const h = new History(undefined, storage);
    for (let i = 0; i < 2005; i++) h.push(`line ${i}`);
    expect(h.all).toHaveLength(2000);
    expect(h.all[0]).toBe("line 5");
    expect(stored(storage)).toHaveLength(2000);
    expect(stored(storage)[1999]).toBe("line 2004");
  });
});

describe("History with storage", () => {
  it("is empty without anything stored, and without a storage", () => {
    expect(new History(10, memory()).all).toEqual([]);
    expect(new History(10).all).toEqual([]);
  });

  it("saves lines and loads them in a new instance, in order, ready for Up", () => {
    const storage = memory();
    const first = new History(10, storage);
    first.push("one");
    first.push("two");
    const second = new History(10, storage);
    expect(second.all).toEqual(["one", "two"]);
    expect(second.previous("draft")).toBe("two");
    expect(second.previous("two")).toBe("one");
  });

  it("does not store blank lines or immediate repeats", () => {
    const storage = memory();
    const h = new History(10, storage);
    h.push("a");
    h.push("a");
    h.push("  ");
    expect(stored(storage)).toEqual(["a"]);
  });

  it("loads at most the newest `max` lines", () => {
    const storage = memory();
    storage.data.set(HISTORY_KEY, JSON.stringify(["a", "b", "c", "d"]));
    expect(new History(2, storage).all).toEqual(["c", "d"]);
  });

  it("merges with lines another page added, instead of overwriting them", () => {
    const storage = memory();
    const pageA = new History(10, storage);
    const pageB = new History(10, storage);
    pageA.push("from A");
    pageB.push("from B");
    pageA.push("from A again");
    expect(stored(storage)).toEqual(["from A", "from B", "from A again"]);
    expect(pageA.all).toEqual(["from A", "from A again"]); // a page's own walk is not reshuffled
  });

  it("caps the stored list too when merging", () => {
    const storage = memory();
    storage.data.set(HISTORY_KEY, JSON.stringify(["a", "b"]));
    const h = new History(2, storage);
    h.push("c");
    expect(stored(storage)).toEqual(["b", "c"]);
  });

  it("ignores stored data that is corrupted or of the wrong shape", () => {
    for (const bad of ["not json", '{"a":1}', "42", "null", '["ok", 1, "", "  ", "fine"]']) {
      const storage = memory();
      storage.data.set(HISTORY_KEY, bad);
      const h = new History(10, storage);
      expect(h.all, bad).toEqual(bad.startsWith("[") ? ["ok", "fine"] : []);
      h.push("new");
      expect(stored(storage).at(-1)).toBe("new");
    }
  });

  it("keeps working in memory when the storage throws", () => {
    const broken: KeyValueStorage = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("full");
      },
      removeItem: () => undefined,
    };
    const h = new History(10, broken);
    expect(() => h.push("x")).not.toThrow();
    expect(h.all).toEqual(["x"]);
  });
});
