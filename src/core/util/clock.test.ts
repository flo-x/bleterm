import { describe, expect, it } from "vitest";
import { formatClock } from "./clock";

/** A local time on an arbitrary day, so the test holds in any time zone. */
const at = (h: number, m: number, s: number, ms: number) => new Date(2026, 10, 28, h, m, s, ms).getTime();

describe("formatClock", () => {
  it("is HH:MM:SS.mmm with every part padded", () => {
    expect(formatClock(at(14, 8, 3, 123))).toBe("14:08:03.123");
    expect(formatClock(at(0, 0, 0, 0))).toBe("00:00:00.000");
    expect(formatClock(at(9, 5, 7, 4))).toBe("09:05:07.004");
    expect(formatClock(at(23, 59, 59, 999))).toBe("23:59:59.999");
  });

  it("shows no date", () => {
    expect(formatClock(at(12, 0, 0, 0))).toMatch(/^\d\d:\d\d:\d\d\.\d{3}$/);
  });
});
