/** The standard CRC-32 (IEEE 802.3, as in zlib, PNG and Ethernet). */
const TABLE: Uint32Array = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

/**
 * CRC-32 of `data`, as an unsigned 32-bit number. To checksum data in pieces, pass the result
 * for the previous piece as `previous`.
 */
export function crc32(data: Uint8Array, previous = 0): number {
  let c = (previous ^ 0xffffffff) >>> 0;
  for (let i = 0; i < data.length; i++) c = TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** `0x` and eight lowercase hex digits, the form used in the transfer protocol. */
export function formatCrc32(value: number): string {
  return `0x${(value >>> 0).toString(16).padStart(8, "0")}`;
}
