/**
 * Compression of an upload with tamp (https://github.com/BrianPugh/tamp), a small LZ compressor built
 * for microcontrollers: the device decompresses with a window buffer of 2^window bytes. The library is
 * WebAssembly and is loaded on first use, so nothing is loaded when compression is off. See D-054.
 */
import type { Compression } from "./protocol";

/** Window of the compressor in bits: 10 is 1 KiB of RAM on the device, and tamp's default. Must be 8 to 15. */
export const TAMP_WINDOW_BITS = 10;

/** What the compressor is told. `lazy_matching` costs time here only; the device sees no difference. */
const TAMP_OPTIONS = { window: TAMP_WINDOW_BITS, literal: 8, extended: true, lazy_matching: true } as const;

/** The bytes to send for a file, and how they are encoded. */
export interface Encoded {
  data: Uint8Array;
  compression: Compression;
  /** Why the file was sent as it is although compression was asked for; empty otherwise. */
  note: string;
}

/** Compresses `bytes` into a tamp stream (header included). Throws if the library cannot be loaded or fails. */
export async function tampCompress(bytes: Uint8Array, window: number = TAMP_WINDOW_BITS): Promise<Uint8Array> {
  const tamp = await import("@brianpugh/tamp");
  return tamp.compress(bytes, { ...TAMP_OPTIONS, window });
}

/** The inverse of `tampCompress`; for tests and the simulated device. */
export async function tampDecompress(bytes: Uint8Array): Promise<Uint8Array> {
  const tamp = await import("@brianpugh/tamp");
  return tamp.decompress(bytes);
}

export interface EncodeOptions {
  compress: boolean;
  /** Window in bits (8 to 15) of the compressed stream. */
  window?: number;
  /** False when the device accepts no uncompressed file: the file is then compressed even if that makes it larger, and a failure throws. */
  allowPlain?: boolean;
}

/**
 * The bytes to send for `bytes`. With `compress` false the file goes as it is. With it true the file
 * is compressed, but if that is not smaller (already compressed data) or compression fails, it goes as
 * it is, with a note saying why (unless `allowPlain` is false, see there).
 */
export async function encodeForUpload(bytes: Uint8Array, options: EncodeOptions): Promise<Encoded> {
  const { compress, window = TAMP_WINDOW_BITS, allowPlain = true } = options;
  const plain: Encoded = { data: bytes, compression: { kind: "none" }, note: "" };
  if (!compress) return plain;
  try {
    const packed = await tampCompress(bytes, window);
    if (allowPlain && packed.length >= bytes.length) {
      return { ...plain, note: "Not compressed: the file does not get smaller." };
    }
    return { data: packed, compression: { kind: "tamp", window, uncompressedSize: bytes.length }, note: "" };
  } catch (e) {
    const why = e instanceof Error ? e.message : String(e);
    if (!allowPlain) throw new Error(`The device needs compressed files and compression failed: ${why}`);
    return { ...plain, note: `Not compressed: ${why}` };
  }
}
