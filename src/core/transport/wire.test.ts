import { describe, expect, it } from "vitest";
import {
  DELAY_DEFAULT,
  decodeBinaryFrame,
  encodeDataFrame,
  encodeWriteFrame,
  parseServerMessage,
} from "./wire";

describe("binary frames", () => {
  it("round-trips a write frame", () => {
    const bytes = Uint8Array.from([1, 2, 3, 250]);
    const frame = decodeBinaryFrame(encodeWriteFrame({ requestId: 70000, chunkSize: 20, chunkDelayMs: 0, bytes }));
    expect(frame).toEqual({ kind: "write", requestId: 70000, chunkSize: 20, chunkDelayMs: 0, bytes });
  });

  it("keeps the default delay marker and an empty payload", () => {
    const frame = decodeBinaryFrame(
      encodeWriteFrame({ requestId: 1, chunkSize: 0, chunkDelayMs: DELAY_DEFAULT, bytes: new Uint8Array() }),
    );
    expect(frame).toMatchObject({ kind: "write", chunkSize: 0, chunkDelayMs: DELAY_DEFAULT });
    expect((frame as { bytes: Uint8Array }).bytes.length).toBe(0);
  });

  it("round-trips a data frame, also from an ArrayBuffer", () => {
    const encoded = encodeDataFrame(Uint8Array.from([9, 8, 7]));
    expect(decodeBinaryFrame(encoded)).toEqual({ kind: "data", bytes: Uint8Array.from([9, 8, 7]) });
    expect(decodeBinaryFrame(encoded.buffer as ArrayBuffer)).toMatchObject({ kind: "data" });
  });

  it("rejects empty, truncated and unknown frames", () => {
    expect(() => decodeBinaryFrame(new Uint8Array())).toThrow();
    expect(() => decodeBinaryFrame(Uint8Array.from([0x01, 0, 0]))).toThrow(/truncated/);
    expect(() => decodeBinaryFrame(Uint8Array.from([0x7f, 1]))).toThrow(/unknown/);
  });
});

describe("parseServerMessage", () => {
  it("parses responses and events", () => {
    expect(parseServerMessage('{"id":3,"ok":true,"result":null}')).toEqual({ id: 3, ok: true, result: null });
    expect(parseServerMessage('{"id":3,"ok":false,"error":"nope"}')).toEqual({ id: 3, ok: false, error: "nope" });
    expect(parseServerMessage('{"event":"disconnected","data":{"id":"x"}}')).toMatchObject({ event: "disconnected" });
  });

  it("returns null for anything else", () => {
    expect(parseServerMessage("not json")).toBeNull();
    expect(parseServerMessage("42")).toBeNull();
    expect(parseServerMessage('{"event":"bogus","data":{}}')).toBeNull();
    expect(parseServerMessage('{"event":"device"}')).toBeNull();
  });

  it("supplies an error text when the server sent none", () => {
    expect(parseServerMessage('{"id":1,"ok":false}')).toEqual({ id: 1, ok: false, error: "request failed" });
  });
});
