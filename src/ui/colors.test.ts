import { describe, expect, it } from "vitest";
import { cssColor } from "./colors";

describe("cssColor", () => {
  it("keeps hex codes as given", () => {
    expect(cssColor("#1A2b3c")).toBe("#1a2b3c");
    expect(cssColor("#0f0")).toBe("#0f0");
  });

  it("maps names through the dark-background palette, case-insensitively", () => {
    expect(cssColor("Blue")).toBe("#5c9dff");
  });

  it("uses the default colour for black, empty and unknown values", () => {
    expect(cssColor("black")).toBeUndefined();
    expect(cssColor("#000000")).toBeUndefined();
    expect(cssColor("")).toBeUndefined();
    expect(cssColor(undefined)).toBeUndefined();
    expect(cssColor("#12")).toBeUndefined();
    expect(cssColor("not a colour")).toBeUndefined();
  });
});
