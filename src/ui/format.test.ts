import { describe, expect, it } from "vitest";
import { averageRate, formatBytes, formatDuration, formatRate, percent } from "./format";

describe("formatBytes", () => {
  it("uses bytes, KiB, MiB and GiB", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(1023)).toBe("1023 B");
    expect(formatBytes(1024)).toBe("1.00 KiB");
    expect(formatBytes(1536)).toBe("1.50 KiB");
    expect(formatBytes(10 * 1024)).toBe("10.0 KiB");
    expect(formatBytes(16 * 1024 * 1024)).toBe("16.0 MiB");
    expect(formatBytes(3 * 1024 ** 3)).toBe("3.00 GiB");
  });
});

describe("formatDuration", () => {
  it("writes m:ss and h:mm:ss", () => {
    expect(formatDuration(0)).toBe("0:00");
    expect(formatDuration(7_400)).toBe("0:07");
    expect(formatDuration(723_000)).toBe("12:03");
    expect(formatDuration(3_723_000)).toBe("1:02:03");
    expect(formatDuration(-5)).toBe("0:00");
  });
});

describe("percent", () => {
  it("rounds down, so 100 means done, and copes with an empty total", () => {
    expect(percent(0, 1000)).toBe(0);
    expect(percent(999, 1000)).toBe(99);
    expect(percent(1000, 1000)).toBe(100);
    expect(percent(2000, 1000)).toBe(100);
    expect(percent(5, 0)).toBe(0);
  });
});

describe("formatRate", () => {
  it("is a size per second, whole bytes below 1 KiB", () => {
    expect(formatRate(742.4)).toBe("742 B/s");
    expect(formatRate(1536)).toBe("1.50 KiB/s");
    expect(formatRate(0)).toBe("0 B/s");
  });
});

describe("averageRate", () => {
  it("is bytes over the time, or null when either is missing", () => {
    expect(averageRate(1000, 2000)).toBe(500);
    expect(averageRate(0, 2000)).toBeNull();
    expect(averageRate(1000, 0)).toBeNull();
  });
});

