import { describe, expect, it } from "vitest";
import { FlagStore } from "./flag";
import type { KeyValueStorage } from "./storage";

function memory(): KeyValueStorage & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => void data.set(k, v),
    removeItem: (k) => void data.delete(k),
  };
}

describe("FlagStore", () => {
  it("gives the fallback until something is saved", () => {
    expect(new FlagStore(memory(), "k").load()).toBe(false);
    expect(new FlagStore(memory(), "k", true).load()).toBe(true);
  });

  it("remembers on and off, also in a new store on the same storage", () => {
    const storage = memory();
    new FlagStore(storage, "k").save(true);
    expect(new FlagStore(storage, "k").load()).toBe(true);
    new FlagStore(storage, "k").save(false);
    expect(new FlagStore(storage, "k", true).load()).toBe(false); // a saved off beats a fallback of on
  });

  it("keeps separate settings under separate keys", () => {
    const storage = memory();
    new FlagStore(storage, "a").save(true);
    expect(new FlagStore(storage, "b").load()).toBe(false);
  });

  it("ignores unexpected stored values and storage that throws", () => {
    const storage = memory();
    storage.data.set("k", "maybe");
    expect(new FlagStore(storage, "k").load()).toBe(false);
    const broken: KeyValueStorage = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("full");
      },
      removeItem: () => undefined,
    };
    const flag = new FlagStore(broken, "k", true);
    expect(flag.load()).toBe(true);
    expect(() => flag.save(false)).not.toThrow();
  });
});
