/**
 * A device that receives files the way the firmware does (docs/FILETRANSFER.md), for tests and
 * for the simulator. It asks for blocks, repeats its own request when nothing arrives, ignores
 * blocks at offsets it is already past, verifies the CRC, and can lose messages on purpose.
 */
import { crc32 } from "./crc32";
import { tampDecompress } from "./compress";
import { OTA_TARGET, fromBase64, parseCompression, type Compression, type DeviceTransferStatus } from "./protocol";
import { FILE_ABORT_CONTROL, FILE_BLOCK_CONTROL, FILE_QUERY_CONTROL, FILE_START_CONTROL } from "../session/controls";

export interface ReceiverOptions {
  /** Longest base64 text the device accepts in a block; sent as `max` in its requests. */
  blockMax: number;
  /** The device repeats its block request after this long without a block; null never repeats. */
  repeatRequestMs: number | null;
  /** After this many repeats without a block the device gives up with an ERROR status. */
  maxRepeats: number;
  /** Largest file the device accepts. */
  capacity: number;
  /** Fraction (0 to 1) of file-transfer messages lost, in each direction. */
  dropRate: number;
  /**
   * Random delay of each message the device sends to the app, as tiers: each message falls in a tier
   * with probability `share` and waits a uniformly random time in `[minMs, maxMs]`. Delays are drawn
   * independently, so a delayed message can be overtaken by a later one. Null sends at once.
   */
  delay: DelayTier[] | null;
  /** Seed of the pseudo-random choice of lost messages, so a test run is repeatable. */
  seed: number;
  /** Report ERROR (with `failMessage`) once this many bytes have been received. */
  failAtOffset: number | null;
  failMessage: string;
  /** Stop requesting blocks, and answer nothing, once this many bytes have been received. */
  stallAtOffset: number | null;
}

export interface DelayTier {
  /** Probability of this tier; the shares of a profile add up to 1. */
  share: number;
  minMs: number;
  maxMs: number;
}

/** 70% at once, 25% after 10 to 50 ms, 5% after 50 to 200 ms. */
export const SLOW_LINK_DELAY: DelayTier[] = [
  { share: 0.7, minMs: 0, maxMs: 0 },
  { share: 0.25, minMs: 10, maxMs: 50 },
  { share: 0.05, minMs: 50, maxMs: 200 },
];

export const DEFAULT_RECEIVER_OPTIONS: ReceiverOptions = {
  blockMax: 340,
  repeatRequestMs: 3000,
  maxRepeats: 20,
  capacity: 1024 * 1024,
  dropRate: 0,
  delay: null,
  seed: 1,
  failAtOffset: null,
  failMessage: "write error",
  stallAtOffset: null,
};

/** Small, fast, seedable pseudo-random generator (mulberry32). */
function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface ReceiverLogEntry {
  direction: "in" | "out";
  controlId: string;
  payload: string;
  /** True when the message was lost on purpose. */
  dropped: boolean;
}

export class SimulatedFileReceiver {
  readonly options: ReceiverOptions;
  /** Files received completely, by device file name. */
  readonly files = new Map<string, Uint8Array>();
  /** Every file-transfer message in either direction, including the lost ones. */
  readonly log: ReceiverLogEntry[] = [];

  status: DeviceTransferStatus = "IDLE";
  token = "";
  filename = "";
  message = "";
  received = 0;

  /** Bytes the app will send (the compressed size when compressed). */
  private size = 0;
  private compression: Compression = { kind: "none" };
  /** True while the last block is being decompressed; blocks and repeats are ignored meanwhile. */
  private finishing = false;
  private crc = 0;
  private data = new Uint8Array(0);
  private repeats = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private stalled = false;
  private readonly random: () => number;
  /** A generator of its own for the delays, so that adding delays does not change which messages are lost. */
  private readonly delayRandom: () => number;
  private readonly inFlight = new Set<ReturnType<typeof setTimeout>>();

  constructor(
    private readonly sendToApp: (controlId: string, payload: string) => void,
    options: Partial<ReceiverOptions> = {},
  ) {
    this.options = { ...DEFAULT_RECEIVER_OPTIONS, ...options };
    this.random = seeded(this.options.seed);
    this.delayRandom = seeded((this.options.seed ^ 0x9e3779b9) >>> 0);
  }

  dispose(): void {
    clearTimeout(this.timer);
    this.inFlight.forEach((t) => clearTimeout(t));
    this.inFlight.clear();
  }

  /** A message from the app (`CMDSFQ`, `CMDSFS`, `CMDSFB` or `CMDSFA`). */
  handle(controlId: string, payload: string): void {
    const dropped = this.lose();
    this.log.push({ direction: "in", controlId, payload, dropped });
    if (dropped || this.stalled) return;
    switch (controlId) {
      case FILE_QUERY_CONTROL:
        this.sendStatus();
        return;
      case FILE_START_CONTROL:
        this.onStart(payload);
        return;
      case FILE_BLOCK_CONTROL:
        this.onBlock(payload);
        return;
      case FILE_ABORT_CONTROL:
        if (this.status === "ACTIVE" && payload === this.token) {
          this.stop("ABORTED", "aborted by the app");
        }
        return;
    }
  }

  // ---- receiving ----

  private onStart(payload: string): void {
    const [filename = "", token = "", compressionField = "", size = "", crc = ""] = payload.split(";");
    if (this.status === "ACTIVE" && token === this.token) {
      if (!this.finishing) this.request(); // a repeated start: the device asks for a block again
      return;
    }
    clearTimeout(this.timer);
    this.stalled = false;
    this.finishing = false;
    this.token = token;
    this.filename = filename;
    this.size = /^\d+$/.test(size) ? Number(size) : -1;
    this.crc = /^0x[0-9a-f]{8}$/.test(crc) ? parseInt(crc.slice(2), 16) : -1;
    this.received = 0;
    this.message = "";
    if (filename !== OTA_TARGET && !filename.startsWith("/")) return this.stop("ERROR", "file name must start with /");
    const compression = parseCompression(compressionField);
    if (!compression) return this.stop("ERROR", "unknown compression");
    this.compression = compression;
    if (this.size < 0 || this.crc < 0) return this.stop("ERROR", "bad start message");
    const fileSize = compression.kind === "tamp" ? compression.uncompressedSize : this.size;
    if (fileSize > this.options.capacity) return this.stop("ERROR", "file too large");
    this.data = new Uint8Array(this.size);
    this.status = "ACTIVE";
    this.repeats = 0;
    this.request();
  }

  private onBlock(payload: string): void {
    if (this.status !== "ACTIVE" || this.finishing) return;
    const [token = "", offsetText = "", base64 = ""] = payload.split(";");
    if (token !== this.token || !/^\d+$/.test(offsetText)) return;
    const offset = Number(offsetText);
    if (offset !== this.received) return; // behind: already have it; ahead: a gap, wait for the right one
    if (base64.length > this.options.blockMax) return this.stop("ERROR", "block larger than requested");
    const block = fromBase64(base64);
    if (!block || this.received + block.length > this.size) return this.stop("ERROR", "bad block");

    this.data.set(block, this.received);
    this.received += block.length;
    this.repeats = 0;
    const { failAtOffset, stallAtOffset } = this.options;
    if (failAtOffset !== null && this.received >= failAtOffset) return this.stop("ERROR", this.options.failMessage);
    if (this.received === this.size) return this.finish();
    if (stallAtOffset !== null && this.received >= stallAtOffset) {
      this.stalled = true;
      clearTimeout(this.timer);
      return;
    }
    this.request();
  }

  /** All bytes are here: decompress if needed, check the size and the CRC of the file, and report. */
  private finish(): void {
    clearTimeout(this.timer);
    const token = this.token;
    const done = (file: Uint8Array | string) => {
      if (this.token !== token || this.status !== "ACTIVE") return; // another transfer started meanwhile
      this.finishing = false;
      if (typeof file === "string") return this.stop("ERROR", file);
      if (crc32(file) !== this.crc) return this.stop("ERROR", "crc mismatch");
      this.files.set(this.filename, file);
      this.stop("OK", "");
    };
    if (this.compression.kind === "none") return done(this.data);
    const expected = this.compression.uncompressedSize;
    this.finishing = true;
    tampDecompress(this.data).then(
      (file) => done(file.length === expected ? file : "decompressed size mismatch"),
      () => done("decompression failed"),
    );
  }

  /** Ends the transfer in `status` and tells the app, unasked. */
  private stop(status: DeviceTransferStatus, message: string): void {
    clearTimeout(this.timer);
    this.status = status;
    this.message = message;
    this.sendStatus();
  }

  // ---- sending ----

  /** Asks for the block at `received`, and again after `repeatRequestMs` if nothing arrives. */
  private request(): void {
    clearTimeout(this.timer);
    this.emit(FILE_BLOCK_CONTROL, `${this.token};${this.received};${this.options.blockMax}`);
    const { repeatRequestMs, maxRepeats } = this.options;
    if (repeatRequestMs === null) return;
    this.timer = setTimeout(() => {
      if (this.status !== "ACTIVE") return;
      if (++this.repeats > maxRepeats) return this.stop("ERROR", "receive timeout");
      this.request();
    }, repeatRequestMs);
  }

  private sendStatus(): void {
    this.emit(FILE_QUERY_CONTROL, `${this.status};${this.token};${this.filename};${this.received};${this.message}`);
  }

  private emit(controlId: string, payload: string): void {
    const dropped = this.lose();
    this.log.push({ direction: "out", controlId, payload, dropped });
    if (dropped) return;
    const wait = this.pickDelay();
    if (wait <= 0) {
      this.sendToApp(controlId, payload);
      return;
    }
    const timer = setTimeout(() => {
      this.inFlight.delete(timer);
      this.sendToApp(controlId, payload);
    }, wait);
    this.inFlight.add(timer);
  }

  private pickDelay(): number {
    const tiers = this.options.delay;
    if (!tiers) return 0;
    let pick = this.delayRandom();
    for (const t of tiers) {
      if (pick < t.share) return t.minMs + this.delayRandom() * (t.maxMs - t.minMs);
      pick -= t.share;
    }
    return 0;
  }

  private lose(): boolean {
    return this.options.dropRate > 0 && this.random() < this.options.dropRate;
  }
}

