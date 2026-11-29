/**
 * What the connected firmware accepts for uploads, from the `fileCompression` capability: the values
 * are those of the compression field of `CMDSFS` (`U`, `T10`, ...). Firmware that reports nothing is
 * taken to accept only uncompressed files. See D-055.
 */
import type { FirmwareCapabilities } from "../protocol/codec";
import { TAMP_WINDOW_BITS } from "./compress";

export interface CompressionSupport {
  /** The device accepts the file as it is (`U`). */
  plain: boolean;
  /** The device accepts tamp, with this window in bits; null when it does not. */
  tamp: { window: number } | null;
  /** At least one way of sending a file exists. */
  usable: boolean;
}

export function compressionSupport(caps: FirmwareCapabilities | null): CompressionSupport {
  const list = caps?.fileCompression;
  if (!list) return { plain: true, tamp: null, usable: true };
  const plain = list.includes("U");
  let tamp: CompressionSupport["tamp"] = null;
  for (const entry of list) {
    const m = /^T(\d{1,2})?(?:-.*)?$/.exec(entry); // "T", "T10" or "T10-..."
    if (!m) continue;
    const window = m[1] === undefined ? TAMP_WINDOW_BITS : Number(m[1]);
    if (window < 8 || window > 15) continue;
    tamp = { window };
    break;
  }
  return { plain, tamp, usable: plain || tamp !== null };
}
