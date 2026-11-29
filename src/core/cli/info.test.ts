import { describe, expect, it } from "vitest";
import { formatDuration } from "./info";

describe("formatDuration", () => {
  it("uses the largest relevant unit", () => {
    expect(formatDuration(4_900)).toBe("4s");
    expect(formatDuration(192_000)).toBe("3m12s");
    expect(formatDuration(5_411_713)).toBe("1h30m11s");
  });
});
