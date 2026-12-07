import { describe, expect, it } from "vitest";
import { UnhandledStore } from "./unhandled";

const m = (at: number, value = String(at)) => ({ at, type: "TEXT", value });

describe("UnhandledStore", () => {
  it("lists controls sorted, with the last message and the count", () => {
    const store = new UnhandledStore(10);
    store.add("B", m(1));
    store.add("A", m(2));
    store.add("B", m(3));
    expect(store.summaries()).toEqual([
      { controlId: "A", count: 1, last: m(2) },
      { controlId: "B", count: 2, last: m(3) },
    ]);
  });

  it("returns the messages of a control newest first", () => {
    const store = new UnhandledStore(10);
    store.add("A", m(1));
    store.add("A", m(2));
    store.add("A", m(3));
    expect(store.messages("A").map((x) => x.at)).toEqual([3, 2, 1]);
    expect(store.messages("none")).toEqual([]);
  });

  it("drops the oldest messages of a control beyond the limit, without touching the others", () => {
    const store = new UnhandledStore(2);
    for (let i = 1; i <= 4; i++) store.add("A", m(i));
    store.add("B", m(9));
    expect(store.messages("A").map((x) => x.at)).toEqual([4, 3]);
    expect(store.messages("B")).toHaveLength(1);
  });

  it("clears everything", () => {
    const store = new UnhandledStore();
    store.add("A", m(1));
    store.clear();
    expect(store.summaries()).toEqual([]);
  });
});
