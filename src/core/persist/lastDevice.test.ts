import { describe, expect, it } from "vitest";
import { LastDeviceStore } from "./lastDevice";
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

const DEVICE = { id: "AA:BB", name: "DashIO_x", deviceId: "dev-1" };

describe("LastDeviceStore", () => {
  it("returns nothing before anything was saved", () => {
    expect(new LastDeviceStore(memory()).load()).toBeNull();
  });

  it("round-trips a device and survives a new store on the same storage", () => {
    const storage = memory();
    new LastDeviceStore(storage).save(DEVICE);
    expect(new LastDeviceStore(storage).load()).toEqual(DEVICE);
  });

  it("keeps separate values under separate keys", () => {
    const storage = memory();
    new LastDeviceStore(storage, "a").save(DEVICE);
    expect(new LastDeviceStore(storage, "b").load()).toBeNull();
  });

  it("forgets on clear", () => {
    const storage = memory();
    const store = new LastDeviceStore(storage);
    store.save(DEVICE);
    store.clear();
    expect(store.load()).toBeNull();
  });

  it("treats corrupted or incomplete values as nothing", () => {
    const storage = memory();
    const store = new LastDeviceStore(storage, "k");
    for (const bad of ["not json", "42", "null", '{"id":"x"}', '{"id":"","name":"n","deviceId":"d"}', '{"id":1,"name":"n","deviceId":"d"}']) {
      storage.data.set("k", bad);
      expect(store.load(), bad).toBeNull();
    }
  });

  it("ignores extra fields", () => {
    const storage = memory();
    storage.data.set("k", JSON.stringify({ ...DEVICE, extra: true }));
    expect(new LastDeviceStore(storage, "k").load()).toEqual(DEVICE);
  });

  it("does not throw when the storage does", () => {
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
    const store = new LastDeviceStore(broken);
    expect(store.load()).toBeNull();
    expect(() => store.save(DEVICE)).not.toThrow();
    expect(() => store.clear()).not.toThrow();
  });
});
