/**
 * Checks that a file is an ESP32-family application image, the kind that is flashed by an OTA
 * update, by reading its structure. Nothing here proves that the image suits a product or is
 * safe to run: it catches a wrong or damaged file (a bootloader, a partition table, a merged
 * flash dump, a text file, a truncated download).
 *
 * The format (esp-idf, `esp_image_format.h`):
 *
 *   header, 24 bytes: [0] magic 0xE9, [1] segment count (1..16), [12..13] chip id (little-endian),
 *                     [23] 1 when a SHA-256 is appended after the checksum
 *   segments:         each an 8-byte header (load address, data length; 32-bit little-endian) and the data
 *   padding, checksum: pad up to the last byte of a 16-byte block; that byte is 0xEF XOR every byte of
 *                     all the segments' data
 *   SHA-256 (32 bytes) of everything before it, when the header says so
 *   anything after that (for example a secure-boot signature block) is allowed and not looked at
 *
 * An application image starts its first segment with `esp_app_desc_t` (magic 0xABCD5432), which
 * is what tells it from other images that share the header.
 */

const IMAGE_MAGIC = 0xe9;
const HEADER_BYTES = 24;
const SEGMENT_HEADER_BYTES = 8;
const MAX_SEGMENTS = 16;
const CHECKSUM_SEED = 0xef;
const HASH_BYTES = 32;
const APP_DESC_MAGIC = 0xabcd5432;
const APP_DESC_BYTES = 256;

const CHIPS: Record<number, string> = {
  0x0000: "ESP32",
  0x0002: "ESP32-S2",
  0x0005: "ESP32-C3",
  0x0009: "ESP32-S3",
  0x000a: "ESP32-H2 (beta)",
  0x000c: "ESP32-C2",
  0x000d: "ESP32-C6",
  0x0010: "ESP32-H2",
  0x0012: "ESP32-P4",
  0x0017: "ESP32-C5",
};

export interface EspImageInfo {
  /** The chip the image is built for, by name, or its id in hex when it is not a known one. */
  chip: string;
  chipId: number;
  segments: number;
  projectName: string;
  version: string;
  /** Build date and time as the image states them, e.g. `Nov 28 2026 11:02:45`. */
  built: string;
  idfVersion: string;
  /** Whether the image carries a SHA-256, and it was checked and matches; null: none, or it could not be computed. */
  hashVerified: boolean | null;
  /** Bytes after the image proper (such as a signature block). */
  trailing: number;
}

export type EspImageCheck = { ok: true; info: EspImageInfo } | { ok: false; problem: string };

const u16 = (b: Uint8Array, at: number) => b[at] | (b[at + 1] << 8);
const u32 = (b: Uint8Array, at: number) => (b[at] | (b[at + 1] << 8) | (b[at + 2] << 16) | (b[at + 3] << 24)) >>> 0;

/** A fixed-size, zero-terminated ASCII field. */
function cString(b: Uint8Array, at: number, size: number): string {
  let end = at;
  while (end < at + size && b[end] !== 0) end++;
  return String.fromCharCode(...b.subarray(at, end)).replace(/[^\x20-\x7e]/g, "?");
}

async function sha256(bytes: Uint8Array): Promise<Uint8Array | null> {
  const subtle = globalThis.crypto?.subtle; // missing in pages served over plain http (other than localhost)
  if (!subtle) return null;
  try {
    return new Uint8Array(await subtle.digest("SHA-256", bytes as BufferSource));
  } catch {
    return null;
  }
}

const bad = (problem: string): EspImageCheck => ({ ok: false, problem });

export async function checkEspImage(bytes: Uint8Array): Promise<EspImageCheck> {
  if (bytes.length < HEADER_BYTES) return bad("The file is too small to be a firmware image.");
  if (bytes[0] !== IMAGE_MAGIC) {
    return bad(
      bytes[0] === 0xff
        ? "This does not look like an application image: it starts like a raw flash dump (a merged image with a bootloader). Use the application's own .bin."
        : "This is not an ESP32 firmware image: it does not start with the byte 0xE9.",
    );
  }
  const segments = bytes[1];
  if (segments < 1 || segments > MAX_SEGMENTS) return bad(`The image header is not valid (${segments} segments).`);
  const chipId = u16(bytes, 12);
  if (bytes[23] > 1) return bad("The image header is not valid (hash flag).");
  const hashAppended = bytes[23] === 1;

  // Walk the segments: they must fit in the file, and their bytes feed the checksum.
  let pos = HEADER_BYTES;
  let checksum = CHECKSUM_SEED;
  let firstData = -1;
  let firstLength = 0;
  for (let i = 0; i < segments; i++) {
    if (pos + SEGMENT_HEADER_BYTES > bytes.length) return bad(`The file ends inside the header of segment ${i + 1}: it is truncated.`);
    const length = u32(bytes, pos + 4);
    const data = pos + SEGMENT_HEADER_BYTES;
    if (length > bytes.length - data) return bad(`Segment ${i + 1} is longer than the file: the file is truncated.`);
    if (i === 0) {
      firstData = data;
      firstLength = length;
    }
    for (let k = data; k < data + length; k++) checksum ^= bytes[k];
    pos = data + length;
  }

  const checksumAt = pos + (15 - (pos % 16));
  if (checksumAt >= bytes.length) return bad("The file ends before the image's checksum: it is truncated.");
  if (bytes[checksumAt] !== checksum) return bad("The image's checksum does not match: the file is damaged.");
  let end = checksumAt + 1;

  let hashVerified: boolean | null = null;
  if (hashAppended) {
    if (end + HASH_BYTES > bytes.length) return bad("The file ends before the image's SHA-256: it is truncated.");
    const computed = await sha256(bytes.subarray(0, end));
    if (computed) {
      const stored = bytes.subarray(end, end + HASH_BYTES);
      if (computed.some((v, i) => v !== stored[i])) return bad("The image's SHA-256 does not match: the file is damaged.");
      hashVerified = true;
    }
    end += HASH_BYTES;
  }

  // The first segment of an application starts with its descriptor.
  if (firstLength < APP_DESC_BYTES || u32(bytes, firstData) !== APP_DESC_MAGIC) {
    return bad(
      "This is an ESP32 image but not an application: it has no application descriptor (it may be a bootloader or a partition table).",
    );
  }
  const desc = firstData;
  return {
    ok: true,
    info: {
      chip: CHIPS[chipId] ?? `chip 0x${chipId.toString(16).padStart(4, "0")}`,
      chipId,
      segments,
      version: cString(bytes, desc + 16, 32),
      projectName: cString(bytes, desc + 48, 32),
      built: `${cString(bytes, desc + 96, 16)} ${cString(bytes, desc + 80, 16)}`.trim(),
      idfVersion: cString(bytes, desc + 112, 32),
      hashVerified,
      trailing: bytes.length - end,
    },
  };
}

/** One line for the screen, e.g. `ESP32-S3 · myproject 1.2.0 · built … · checksum and SHA-256 OK`. */
export function describeEspImage(info: EspImageInfo): string {
  const parts = [info.chip, [info.projectName, info.version].filter(Boolean).join(" ")];
  if (info.built) parts.push(`built ${info.built}`);
  parts.push(info.hashVerified ? "checksum and SHA-256 OK" : "checksum OK");
  return parts.filter(Boolean).join(" · ");
}
