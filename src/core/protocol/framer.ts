const NEWLINE = 0x0a;

/** Above this many buffered bytes without a newline, the partial line is dropped. */
export const MAX_LINE_BYTES = 64 * 1024;

/**
 * Rebuilds newline-terminated DashIO messages from BLE notification chunks.
 *
 * Chunks are split at arbitrary byte positions (possibly inside a multi-byte UTF-8 character),
 * so bytes are buffered and only decoded once a complete line is available.
 */
export class LineFramer {
  private pending = new Uint8Array(0);
  private readonly decoder = new TextDecoder("utf-8");

  constructor(private readonly onOverflow?: (droppedBytes: number) => void) {}

  /** Feeds one chunk and returns the complete lines it finished, without their trailing newline. */
  push(chunk: Uint8Array): string[] {
    const data = concat(this.pending, chunk);
    const lines: string[] = [];
    let start = 0;
    for (let i = 0; i < data.length; i++) {
      if (data[i] === NEWLINE) {
        lines.push(this.decoder.decode(data.subarray(start, i)));
        start = i + 1;
      }
    }
    this.pending = data.slice(start);
    if (this.pending.length > MAX_LINE_BYTES) {
      this.onOverflow?.(this.pending.length);
      this.pending = new Uint8Array(0);
    }
    return lines;
  }

  reset(): void {
    this.pending = new Uint8Array(0);
  }
}

function concat(a: Uint8Array, b: Uint8Array): Uint8Array {
  if (a.length === 0) return b;
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}
