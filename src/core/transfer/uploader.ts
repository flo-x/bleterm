/**
 * Uploads one file at a time to the device's file-receive protocol (docs/FILETRANSFER.md).
 *
 * The device drives the transfer: it asks for the data at an offset (`CMDSFB` request) and the
 * app answers with that block, so the app is a stateless responder. Because messages can be
 * lost in either direction, the app also watches for silence: when no request has arrived for
 * `quietTimeoutMs` it asks the device for its status (`CMDSFQ`), and from the second expiry on
 * it also re-sends the last block. As long as requests keep arriving it never queries.
 */
import { encodeForUpload } from "./compress";
import { MAX_UPLOAD_BYTES, encodeAbort, encodeBlock, encodeStart, parseBlockRequest, parseStatus, rawBytesForBase64, validateUploadTarget } from "./protocol";
import type { Compression, FileStatus } from "./protocol";
import { crc32 } from "./crc32";
import { addToRate, startRate, type RateState } from "./rate";
import { DEFAULT_UPLOAD_OPTIONS, type UploadOptions } from "./options";
import { FILE_ABORT_CONTROL, FILE_BLOCK_CONTROL, FILE_QUERY_CONTROL, FILE_START_CONTROL } from "../session/controls";
import type { SendTextOptions, Session, SessionState } from "../session/session";
import { Emitter } from "../util/emitter";

/** What the uploader needs from the connection; `sessionLink` adapts a `Session`. */
export interface TransferLink {
  readonly state: SessionState;
  /**
   * Sends one `TEXT` message for `controlId`; rejects when it cannot be sent. Without `payload`
   * the message has no argument at all, as the status query needs.
   */
  sendText(controlId: string, payload?: string, options?: SendTextOptions): Promise<void>;
  /** Incoming `TEXT` messages; returns the unsubscribe function. */
  onText(listener: (controlId: string, value: string) => void): () => void;
  onState(listener: (state: SessionState) => void): () => void;
}

export function sessionLink(session: Session): TransferLink {
  return {
    get state() {
      return session.state;
    },
    sendText: (controlId, payload, options) => session.sendText(controlId, payload, options),
    onText: (listener) => session.events.on("text", (t) => listener(t.controlId, t.value)),
    onState: (listener) => session.events.on("state", listener),
  };
}

export type UploadState = "starting" | "sending" | "cancelling" | "ok" | "error" | "cancelled";

export const ACTIVE_UPLOAD_STATES: readonly UploadState[] = ["starting", "sending", "cancelling"];

export interface UploadJob {
  /** Identifies this upload to the device: the start time in ms, as a decimal string. */
  token: string;
  fileName: string;
  target: string;
  /** Bytes that are sent: the file's size, or its compressed size. Offsets, `sizeReceived` and progress count these. */
  size: number;
  /** Size of the file itself, which is `size` unless it is compressed. */
  originalSize: number;
  /** How the bytes are encoded (sent in the start message). */
  compression: Compression;
  /** Why the file is not compressed although compression was asked for, or empty. */
  compressionNote: string;
  /** CRC-32 of the file itself, not of the bytes sent: the device checks it after decompressing. */
  crc: number;
  state: UploadState;
  /** Bytes the device is known to hold: the highest offset it asked for, or a size it reported. */
  offset: number;
  /** Why the upload failed or ended, or a note while it waits (e.g. for a reconnection). */
  message: string;
  startedAt: number;
  finishedAt: number | null;
  /** Who started it (`LAYOUT_ORIGIN` for the layout tab, `FIRMWARE_ORIGIN` for the firmware tab), or null for a file chosen on the upload tab. */
  origin: string | null;
  /** True while the link is down and the upload waits for the reconnection. */
  paused: boolean;
  /**
   * Bytes of the file that were handed to the link more than once: a block sent again (a repeated
   * request, a re-send after silence) counts for the part of it that had been sent before. Counted
   * when the block is queued for sending, so a block that then fails to go out still counts.
   */
  resentBytes: number;
  /** The speed average (see `rate.ts`), started at the first block request; null before it. */
  rate: RateState | null;
}

export interface UploaderEvents {
  /** The current upload changed: progress, state or message. */
  job: UploadJob;
  /** The latest transfer status the device reported (for any transfer), or null at first. */
  deviceStatus: FileStatus | null;
}

/** What `start` needs: the file's name and contents. */
export interface UploadFile {
  name: string;
  bytes: Uint8Array;
}

type Phase = "start" | "quiet";

interface Running {
  job: UploadJob;
  bytes: Uint8Array;
  /** The end of the furthest block handed to the link so far; a block that starts before it is partly a repeat. */
  sentThrough: number;
  /** `job.offset` when `job.rate` last took progress into account. */
  rateOffset: number;
  /** The `max` of the latest block request: the longest base64 text the device accepts. */
  lastMax: number | null;
  /** The block most recently sent, for re-sending after silence. */
  lastBlock: { offset: number; length: number } | null;
  /** The furthest offset the device has asked for; a request at or before it is a repeat. -1 before the first. */
  furthest: number;
  /** Block requests in a row that were repeats. */
  repeats: number;
  /** Aborts the upload when no block request comes for `noRequestTimeoutMs`. */
  idleTimer: ReturnType<typeof setTimeout> | undefined;
  /** In the "start" phase: the start message is re-sent on expiry. In "quiet": the ladder runs. */
  phase: Phase;
  /** Start messages re-sent in the current "start" phase. */
  resends: number;
  /** Quiet-timer expiries since the last sign of life. */
  quietExpiries: number;
  timer: ReturnType<typeof setTimeout> | undefined;
}

export class FileUploader {
  readonly events = new Emitter<UploaderEvents>();
  deviceStatus: FileStatus | null = null;

  private running: Running | null = null;
  private last: UploadJob | null = null;
  private lastToken = "";
  /** The transfer the device may still be sending requests for after an abort. */
  private aborted: { token: string; sentAt: number } | null = null;
  private readonly offs: Array<() => void>;

  constructor(
    private readonly link: TransferLink,
    private readonly options: UploadOptions = DEFAULT_UPLOAD_OPTIONS,
  ) {
    this.offs = [
      link.onText((controlId, value) => this.onText(controlId, value)),
      link.onState((state) => this.onState(state)),
    ];
  }

  /** The running upload, or the one that finished last; null before the first. */
  get job(): UploadJob | null {
    const job = this.running?.job ?? this.last;
    return job ? { ...job } : null;
  }

  get busy(): boolean {
    return this.running !== null;
  }

  /**
   * Starts uploading. Throws when the upload cannot start at all (not connected, another upload
   * running, invalid name, file empty or too large); once it has started, everything else is
   * reported through the `job` event.
   */
  async start(file: UploadFile, target: string, options: { origin?: string; compress?: boolean; tampWindow?: number; allowPlain?: boolean } = {}): Promise<void> {
    if (this.running) throw new Error("An upload is already running");
    if (this.link.state !== "ready") throw new Error("Not connected to the device");
    const targetError = validateUploadTarget(target);
    if (targetError) throw new Error(targetError);
    if (file.bytes.length === 0) throw new Error("The file is empty");
    if (file.bytes.length > MAX_UPLOAD_BYTES) {
      throw new Error(`The file is larger than ${MAX_UPLOAD_BYTES / (1024 * 1024)} MiB`);
    }

    // Compressing takes a moment, and the checks above must still hold when it is done.
    const encoded = await encodeForUpload(file.bytes, {
      compress: options.compress === true,
      window: options.tampWindow,
      allowPlain: options.allowPlain,
    });
    if (this.running) throw new Error("An upload is already running");
    if (this.link.state !== "ready") throw new Error("Not connected to the device");

    let token = String(Date.now());
    if (token === this.lastToken) token = String(Number(token) + 1);
    this.lastToken = token;

    const running: Running = {
      job: {
        token,
        fileName: file.name,
        target,
        size: encoded.data.length,
        originalSize: file.bytes.length,
        compression: encoded.compression,
        compressionNote: encoded.note,
        crc: crc32(file.bytes),
        state: "starting",
        offset: 0,
        message: "",
        startedAt: Date.now(),
        finishedAt: null,
        origin: options.origin ?? null,
        paused: false,
        resentBytes: 0,
        rate: null,
      },
      bytes: encoded.data,
      sentThrough: 0,
      rateOffset: 0,
      lastMax: null,
      lastBlock: null,
      furthest: -1,
      repeats: 0,
      idleTimer: undefined,
      phase: "start",
      resends: 0,
      quietExpiries: 0,
      timer: undefined,
    };
    this.running = running;
    this.aborted = null;
    this.emitJob(running.job);
    await this.sendStart(running);
  }

  /** Aborts the user's upload: tells the device, and waits for it to confirm (see `abortNow`). */
  cancel(): void {
    const r = this.running;
    if (!r || r.job.state === "cancelling") return;
    if (r.job.paused) {
      this.finish(r, "cancelled", "Aborted while disconnected; the device was not told");
      return;
    }
    clearTimeout(r.idleTimer);
    r.job.state = "cancelling";
    r.job.message = "";
    r.quietExpiries = 0;
    r.phase = "quiet";
    this.aborted = { token: r.job.token, sentAt: Date.now() };
    this.emitJob(r.job);
    this.armTimer(r);
    this.send(FILE_ABORT_CONTROL, encodeAbort(r.job.token));
  }

  /**
   * Ends an upload that is being aborted without waiting any longer for the device to confirm
   * (`cancel` already told it). For the user who sees "Aborting…" last too long; the device may
   * still be holding the transfer, and late block requests are still answered with the abort.
   */
  abortNow(): void {
    const r = this.running;
    if (!r || r.job.state !== "cancelling") return;
    this.finish(r, "cancelled", "Aborted; the device was not waited for");
  }

  /** Asks the device for its transfer status; does nothing while an upload of ours is running. */
  async queryStatus(): Promise<void> {
    if (this.running || this.link.state !== "ready") return;
    await this.link.sendText(FILE_QUERY_CONTROL).catch(() => undefined); // no argument at all
  }

  dispose(): void {
    this.offs.forEach((off) => off());
    if (this.running) {
      clearTimeout(this.running.timer);
      clearTimeout(this.running.idleTimer);
    }
    this.running = null;
  }

  // ---- incoming messages ----

  private onText(controlId: string, value: string): void {
    if (controlId === FILE_BLOCK_CONTROL) {
      const request = parseBlockRequest(value);
      if (request) this.onBlockRequest(request.token, request.offset, request.max);
    } else if (controlId === FILE_QUERY_CONTROL) {
      const status = parseStatus(value);
      if (status) this.onStatus(status);
    }
  }

  private onBlockRequest(token: string, offset: number, max: number): void {
    const r = this.running;
    if (!r || r.job.token !== token) {
      this.resendAbort(token); // the device is still on a transfer that was aborted
      return;
    }
    if (r.job.state === "cancelling") {
      this.resendAbort(token);
      return;
    }
    if (offset > r.job.size) return; // not a valid request for this file
    const blockBytes = rawBytesForBase64(max);
    if (blockBytes < 1) {
      this.failAndAbort(r, `The device accepts blocks of only ${max} characters`);
      return;
    }

    // Every request is answered with its block, even a repeat; but a device that keeps asking for blocks
    // we already sent is not going to get anywhere, and the upload is abandoned.
    if (offset > r.furthest) {
      r.furthest = offset;
      r.repeats = 0;
    } else if (++r.repeats > this.options.maxRepeatedRequests) {
      this.failAndAbort(
        r,
        `The device asked for blocks that were already sent more than ${this.options.maxRepeatedRequests} times in a row (the last one at offset ${offset}). The upload was aborted.`,
      );
      return;
    }

    r.lastMax = max;
    if (r.job.state === "starting") {
      r.job.state = "sending";
      r.job.rate = startRate(Date.now()); // the speed is measured from the first request, not from the handshake
      r.rateOffset = offset;
    }
    r.job.message = "";
    this.progress(r, offset);
    r.phase = "quiet";
    r.resends = 0;
    r.quietExpiries = 0;
    this.armTimer(r);
    this.armIdle(r);
    this.emitJob(r.job);
    if (offset < r.job.size) void this.sendBlock(r, offset);
  }

  private onStatus(status: FileStatus): void {
    this.deviceStatus = status;
    this.events.emit("deviceStatus", status);
    const r = this.running;
    if (!r) return;
    const ours = status.token === r.job.token;
    const state = r.job.state;

    switch (status.status) {
      case "OK":
        if (ours) {
          r.job.offset = r.job.size;
          this.finish(r, "ok", status.message);
        }
        return;
      case "ERROR":
        if (ours) this.finish(r, "error", status.message || "The device reported an error");
        return;
      case "ABORTED":
        if (!ours) return;
        if (state === "cancelling") this.finish(r, "cancelled", status.message);
        else this.finish(r, "error", `Aborted by the device${status.message ? `: ${status.message}` : ""}`);
        return;
      case "IDLE":
        // While starting, the device may simply not have processed the start yet.
        if (state === "cancelling") this.finish(r, "cancelled", "");
        else if (state === "sending") this.finish(r, "error", "The device is idle: it lost the transfer");
        return;
      case "ACTIVE": {
        if (!ours || state !== "sending") return;
        const received = status.sizeReceived;
        if (received === null || received > r.job.size) return;
        const laddering = r.quietExpiries > 0;
        if (received > r.job.offset) {
          this.progress(r, received);
          r.quietExpiries = 0; // real progress is a sign of life
          this.armTimer(r);
          this.emitJob(r.job);
        }
        // The device says exactly which offset it still needs; if requests had been lost,
        // answering the status gets the transfer moving again.
        if (laddering && received < r.job.size && r.lastMax !== null) void this.sendBlock(r, received);
        return;
      }
    }
  }

  // ---- timers ----

  private armTimer(r: Running): void {
    clearTimeout(r.timer);
    const ms = r.phase === "start" ? this.options.startTimeoutMs : this.options.quietTimeoutMs;
    r.timer = setTimeout(() => (r.phase === "start" ? this.onStartTimeout(r) : this.onQuiet(r)), ms);
  }

  private armIdle(r: Running): void {
    clearTimeout(r.idleTimer);
    r.idleTimer = setTimeout(() => this.onIdle(r), this.options.noRequestTimeoutMs);
  }

  private onIdle(r: Running): void {
    if (this.running !== r || r.job.paused || r.job.state !== "sending") return;
    this.failAndAbort(
      r,
      `The device sent no block request for ${this.options.noRequestTimeoutMs / 1000} s. The upload was aborted.`,
    );
  }

  private onStartTimeout(r: Running): void {
    if (this.running !== r || r.job.paused) return;
    if (r.resends >= this.options.startRetries) {
      this.failAndAbort(r, "The device did not respond");
      return;
    }
    r.resends++;
    void this.sendStart(r);
  }

  private onQuiet(r: Running): void {
    if (this.running !== r || r.job.paused) return;
    r.quietExpiries++;
    const tooLong = r.quietExpiries > this.options.maxQuietRetries;

    if (r.job.state === "cancelling") {
      if (tooLong) {
        this.finish(r, "cancelled", "Aborted; the device did not confirm");
        return;
      }
      this.armTimer(r);
      if (this.aborted) this.aborted.sentAt = Date.now();
      this.send(FILE_ABORT_CONTROL, encodeAbort(r.job.token));
      return;
    }

    if (tooLong) {
      this.failAndAbort(r, "The device stopped responding");
      return;
    }
    this.armTimer(r);
    this.send(FILE_QUERY_CONTROL, undefined, this.whileRunning(r)); // no argument at all
    // From the second expiry on, the last block may have been lost on its way: send it again.
    // The device ignores a block at an offset it is already past, so a duplicate does no harm.
    if (r.quietExpiries >= 2 && r.lastBlock) void this.sendBlock(r, r.lastBlock.offset, r.lastBlock.length);
  }

  // ---- sending ----

  private async sendStart(r: Running): Promise<void> {
    const { job } = r;
    // Failing to send is not fatal: the timer retries, and gives up after `startRetries`.
    await this.link.sendText(FILE_START_CONTROL, encodeStart(job.target, job.token, job.compression, job.size, job.crc)).catch(() => undefined);
    if (this.running === r && r.phase === "start") this.armTimer(r);
  }

  /** The device is known to hold `offset` bytes (more than before): record it, and feed the speed average. */
  private progress(r: Running, offset: number): void {
    if (offset <= r.job.offset) return;
    r.job.offset = offset;
    if (!r.job.rate) return;
    const rate = addToRate(r.job.rate, Date.now(), offset - r.rateOffset);
    if (rate !== r.job.rate) {
      r.job.rate = rate;
      r.rateOffset = offset; // otherwise the bytes are counted with the next report
    }
  }

  private async sendBlock(r: Running, offset: number, length?: number): Promise<void> {
    if (r.lastMax === null) return;
    const wanted = length ?? rawBytesForBase64(r.lastMax);
    const data = r.bytes.subarray(offset, offset + wanted);
    r.lastBlock = { offset, length: data.length };
    const end = offset + data.length;
    const repeated = Math.max(0, Math.min(end, r.sentThrough) - offset);
    r.sentThrough = Math.max(r.sentThrough, end);
    if (repeated > 0) {
      r.job.resentBytes += repeated;
      this.emitJob(r.job);
    }
    await this.link.sendText(FILE_BLOCK_CONTROL, encodeBlock(r.job.token, offset, data), this.whileRunning(r)).catch(() => undefined);
  }

  /**
   * For messages that only matter while upload `r` is running (block replies, status queries): if
   * writes ahead of them were slow and the upload has ended by their turn, they are not sent. Not for
   * the start and the abort, which must go out even then.
   */
  private whileRunning(r: Running): SendTextOptions {
    return { skipIf: () => this.running !== r };
  }

  /** Fire and forget: loss is handled by the timers, not by the sender. */
  private send(controlId: string, payload?: string, options?: SendTextOptions): void {
    void this.link.sendText(controlId, payload, options).catch(() => undefined);
  }

  /** Answers a block request for an aborted transfer with the abort again, at most once per gap. */
  private resendAbort(token: string): void {
    const aborted = this.aborted;
    if (!aborted || aborted.token !== token) return;
    const now = Date.now();
    if (now - aborted.sentAt < this.options.abortResendGapMs) return;
    aborted.sentAt = now;
    this.send(FILE_ABORT_CONTROL, encodeAbort(token));
  }

  // ---- ending ----

  /** The app gives up: the upload fails, and the device is told to drop it. */
  private failAndAbort(r: Running, message: string): void {
    this.aborted = { token: r.job.token, sentAt: Date.now() };
    this.send(FILE_ABORT_CONTROL, encodeAbort(r.job.token));
    this.finish(r, "error", message);
  }

  private finish(r: Running, state: "ok" | "error" | "cancelled", message: string): void {
    if (this.running !== r) return;
    clearTimeout(r.timer);
    clearTimeout(r.idleTimer);
    r.job.state = state;
    r.job.message = message;
    r.job.paused = false;
    r.job.finishedAt = Date.now();
    this.running = null;
    this.last = r.job;
    this.emitJob(r.job);
  }

  private emitJob(job: UploadJob): void {
    this.events.emit("job", { ...job });
  }

  // ---- the connection ----

  private onState(state: SessionState): void {
    const r = this.running;
    if (!r) {
      // After a (re)connection, learn what the device is doing, so the form can show it.
      if (state === "ready") void this.queryStatus();
      return;
    }
    if (state === "reconnecting") {
      clearTimeout(r.timer);
      clearTimeout(r.idleTimer);
      r.job.paused = true;
      r.job.message = "Link lost; waiting for the reconnection";
      this.emitJob(r.job);
    } else if (state === "idle") {
      if (r.job.state === "cancelling") this.finish(r, "cancelled", "Disconnected");
      else this.finish(r, "error", "Disconnected from the device");
    } else if (state === "ready" && r.job.paused) {
      r.job.paused = false;
      r.job.message = "";
      r.resends = 0;
      r.quietExpiries = 0;
      r.repeats = 0; // the device will ask again for what it still needs, which is no loop
      this.emitJob(r.job);
      if (r.job.state === "cancelling") {
        r.phase = "quiet";
        this.armTimer(r);
        this.send(FILE_ABORT_CONTROL, encodeAbort(r.job.token));
      } else {
        // No query: repeating the start with the same token makes a device that is still
        // receiving ask for a block again, and one that lost its state start over.
        r.phase = "start";
        void this.sendStart(r);
      }
    }
  }
}
