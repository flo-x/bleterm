import { describe, expect, it } from "vitest";
import { menuPosition, nextMenuIndex } from "./menuNav";

const three = [{}, {}, {}];

describe("nextMenuIndex", () => {
  it("moves down and up, wrapping around", () => {
    expect(nextMenuIndex(-1, three, "ArrowDown")).toBe(0);
    expect(nextMenuIndex(0, three, "ArrowDown")).toBe(1);
    expect(nextMenuIndex(2, three, "ArrowDown")).toBe(0);
    expect(nextMenuIndex(-1, three, "ArrowUp")).toBe(2);
    expect(nextMenuIndex(0, three, "ArrowUp")).toBe(2);
    expect(nextMenuIndex(2, three, "ArrowUp")).toBe(1);
  });

  it("goes to the first and last item with Home and End", () => {
    expect(nextMenuIndex(1, three, "Home")).toBe(0);
    expect(nextMenuIndex(1, three, "End")).toBe(2);
  });

  it("skips disabled items", () => {
    const items = [{ disabled: true }, {}, { disabled: true }, {}];
    expect(nextMenuIndex(-1, items, "ArrowDown")).toBe(1);
    expect(nextMenuIndex(1, items, "ArrowDown")).toBe(3);
    expect(nextMenuIndex(3, items, "ArrowDown")).toBe(1);
    expect(nextMenuIndex(1, items, "ArrowUp")).toBe(3);
    expect(nextMenuIndex(1, items, "Home")).toBe(1);
    expect(nextMenuIndex(1, items, "End")).toBe(3);
  });

  it("stays on a single item", () => {
    expect(nextMenuIndex(0, [{}], "ArrowDown")).toBe(0);
    expect(nextMenuIndex(0, [{}], "ArrowUp")).toBe(0);
  });

  it("returns null for other keys and for a menu with nothing enabled", () => {
    expect(nextMenuIndex(0, three, "a")).toBeNull();
    expect(nextMenuIndex(0, three, "Enter")).toBeNull();
    expect(nextMenuIndex(-1, [{ disabled: true }], "ArrowDown")).toBeNull();
    expect(nextMenuIndex(-1, [], "Home")).toBeNull();
  });
});

describe("menuPosition", () => {
  const viewport = { width: 800, height: 600 };
  const menu = { width: 120, height: 40 };

  it("opens below the button, with its right edge aligned", () => {
    expect(menuPosition({ top: 100, bottom: 124, right: 700 }, menu, viewport)).toEqual({ top: 128, left: 580 });
  });

  it("opens above the button when there is no room below", () => {
    expect(menuPosition({ top: 570, bottom: 594, right: 700 }, menu, viewport)).toEqual({ top: 526, left: 580 });
  });

  it("stays on screen sideways", () => {
    expect(menuPosition({ top: 100, bottom: 124, right: 60 }, menu, viewport).left).toBe(8);
    expect(menuPosition({ top: 100, bottom: 124, right: 900 }, menu, viewport).left).toBe(672);
  });
});
