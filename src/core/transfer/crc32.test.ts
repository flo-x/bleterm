import { describe, expect, it } from "vitest";
import { crc32, formatCrc32 } from "./crc32";

const text = (s: string) => new TextEncoder().encode(s);

describe("crc32", () => {
  it("matches the standard check values", () => {
    expect(crc32(text("123456789"))).toBe(0xcbf43926);
    expect(crc32(text(""))).toBe(0);
    expect(crc32(text("The quick brown fox jumps over the lazy dog"))).toBe(0x414fa339);
    expect(crc32(Uint8Array.from([0, 0, 0, 0]))).toBe(0x2144df1c);
  });

  it("can be computed in pieces", () => {
    const data = text("123456789");
    const first = crc32(data.subarray(0, 4));
    expect(crc32(data.subarray(4), first)).toBe(0xcbf43926);
  });

  it("is always unsigned", () => {
    expect(crc32(Uint8Array.from([0xff, 0xff, 0xff, 0xff]))).toBeGreaterThanOrEqual(0);
  });
});

describe("formatCrc32", () => {
  it("writes 0x and eight lowercase hex digits", () => {
    expect(formatCrc32(0xcbf43926)).toBe("0xcbf43926");
    expect(formatCrc32(0)).toBe("0x00000000");
    expect(formatCrc32(0xabc)).toBe("0x00000abc");
    expect(formatCrc32(0xffffffff)).toBe("0xffffffff");
  });
});
