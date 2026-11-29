import { describe, expect, it } from "vitest";
import { LineFramer, MAX_LINE_BYTES } from "./framer";

const bytes = (s: string) => new TextEncoder().encode(s);

describe("LineFramer", () => {
  it("returns several lines contained in one chunk", () => {
    const f = new LineFramer();
    expect(f.push(bytes("\tA\tWHO\n\tA\tCONNECT\n"))).toEqual(["\tA\tWHO", "\tA\tCONNECT"]);
  });

  it("joins a line split across chunks", () => {
    const f = new LineFramer();
    expect(f.push(bytes("\tA\tTE"))).toEqual([]);
    expect(f.push(bytes("XT\tx\thi\n\tA"))).toEqual(["\tA\tTEXT\tx\thi"]);
    expect(f.push(bytes("\tWHO\n"))).toEqual(["\tA\tWHO"]);
  });

  it("decodes a multi-byte character split across chunks", () => {
    const f = new LineFramer();
    const data = bytes("é€\n");
    expect(f.push(data.subarray(0, 1))).toEqual([]);
    expect(f.push(data.subarray(1, 3))).toEqual([]);
    expect(f.push(data.subarray(3))).toEqual(["é€"]);
  });

  it("replaces invalid UTF-8 instead of failing", () => {
    const f = new LineFramer();
    expect(f.push(new Uint8Array([0x61, 0xff, 0x0a]))).toEqual(["a\ufffd"]);
  });

  it("drops an over-long partial line and reports it", () => {
    let dropped = 0;
    const f = new LineFramer((n) => (dropped = n));
    f.push(new Uint8Array(MAX_LINE_BYTES + 1).fill(0x61));
    expect(dropped).toBe(MAX_LINE_BYTES + 1);
    expect(f.push(bytes("ok\n"))).toEqual(["ok"]);
  });
});
