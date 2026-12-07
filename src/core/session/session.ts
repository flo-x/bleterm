import {
  asEventLog,
  asSelector,
  asWho,
  type DashMessage,
  type FirmwareCapabilities,
  MAX_ARG_BYTES,
  msg,
  parseFirmwareCapabilities,
  parseLine,
  sanitizeField,
  utf8Length,
  type WhoReply,
} from "../protocol/codec";
import { LineFramer } from "../protocol/framer";
import { DEFAULT_CHUNK_DELAY_MS, type DeviceSeen, type LinkInfo, type Transport, type Unlisten } from "../transport/types";
import { noop, OperationQueue, sleep } from "../util/async";
import { formatClock } from "../util/clock";
import { Emitter } from "../util/emitter";
import {
  ARGUMENT_CONTROL,
  COMMAND_CONTROL,
  COMMAND_LINE_CONTROL,
  FW_CAP_CONTROL,
  FILE_ABORT_CONTROL,
  FILE_BLOCK_CONTROL,
  FILE_QUERY_CONTROL,
  FILE_START_CONTROL,
  OUTPUT_CONTROLS,
  RUN_CONTROL,
  SERVICE_CONTROL,
} from "./controls";
import { DEFAULT_MAX_UNHANDLED_PER_CONTROL, UnhandledStore, type UnhandledMessage } from "./unhandled";
import { CommandVocabulary, learnAllCommandLists } from "./vocabulary";

/** Text controls the file-transfer protocol uses; the uploader handles them. */
const FILE_CONTROLS: readonly string[] = [FILE_QUERY_CONTROL, FILE_START_CONTROL, FILE_BLOCK_CONTROL, FILE_ABORT_CONTROL];
/** Message types of the connection handshake, which the session consumes. */
const HANDSHAKE_TYPES: readonly string[] = ["WHO", "CONNECT"];

export type SessionState = "idle" | "connecting" | "learning" | "ready" | "reconnecting";

export interface SessionOptions {
  whoTimeoutMs: number;
  /** Long enough for the user to complete BLE pairing, which the device starts on CONNECT. */
  connectTimeoutMs: number;
  statusTimeoutMs: number;
  /** After the STATUS service list, how long to wait for the current service's command list. */
  statusSettleMs: number;
  commandListTimeoutMs: number;
  reconnectWindowMs: number;
  reconnectRetryMs: number;
  chunkDelayMs: number;
  /**
   * The longest a message may take to be written. A write that never finishes would otherwise
   * hold up every message queued behind it, the user's commands included. The BLE bridge has a
   * shorter limit of its own; this one covers the other transports.
   */
  writeTimeoutMs: number;
  /**
   * A write that has not been accepted after this long is reported on screen, while it is still
   * pending and again when it ends, to show where time is lost (see `send`).
   */
  slowWriteMs: number;
  /** Pause after the CMDSVC and CMDCMD messages of a command. */
  commandGapMs: number;
  /** Pause after CMDARG, before CMDRUN. */
  runGapMs: number;
  /** How many unhandled messages are kept for each control ID; the oldest are dropped first. */
  maxUnhandledPerControl: number;
}

export const DEFAULT_SESSION_OPTIONS: SessionOptions = {
  whoTimeoutMs: 5000,
  connectTimeoutMs: 30000,
  statusTimeoutMs: 5000,
  statusSettleMs: 500,
  commandListTimeoutMs: 3000,
  reconnectWindowMs: 15000,
  reconnectRetryMs: 1000,
  chunkDelayMs: DEFAULT_CHUNK_DELAY_MS,
  writeTimeoutMs: 10000,
  slowWriteMs: 500,
  commandGapMs: 20,
  runGapMs: 40,
  maxUnhandledPerControl: DEFAULT_MAX_UNHANDLED_PER_CONTROL,
};

export interface DeviceOutput {
  text: string;
  /** DashIO colour name or hex code; empty for the default colour. */
  color: string;
}

export interface SendTextOptions {
  /**
   * Checked when the message's turn comes in the operation queue, not when it is submitted; when it
   * returns true the message is dropped unsent and `sendText` resolves. Lets a sender withdraw a
   * message that went stale while writes ahead of it were slow.
   */
  skipIf?: () => boolean;
}

export interface Notice {
  level: "info" | "warn" | "error";
  text: string;
}

export interface Traffic {
  direction: "tx" | "rx";
  line: string;
  /**
   * When it happened, in milliseconds since the epoch: for `tx`, the moment the message starts to be
   * written (it has left the queue; it is not known yet whether the device took it); for `rx`, the
   * moment the whole line has been received.
   */
  at: number;
}

/** An incoming `TEXT` message that the session itself does not interpret (not `FW_CAP`). */
export interface TextMessage {
  controlId: string;
  value: string;
}

export interface SessionEvents {
  state: SessionState;
  output: DeviceOutput;
  notice: Notice;
  traffic: Traffic;
  device: DeviceSeen;
  text: TextMessage;
  /** A message that nothing interprets was received and kept in `Session.unhandled`. */
  unhandled: { controlId: string } & UnhandledMessage;
  /** The firmware capabilities changed: received, or forgotten (null) on a new connection. */
  capabilities: FirmwareCapabilities | null;
}

/** Counters for the current connection, kept across automatic reconnections. */
export interface LinkStats {
  /** When the link last reached `ready` (ms since epoch); null before that. */
  readySince: number | null;
  reconnects: number;
  txMessages: number;
  txBytes: number;
  rxMessages: number;
  rxBytes: number;
  /** BLE notifications received; their size shows the device's effective packet size. */
  rxChunks: number;
  largestRxChunk: number;
}

const emptyStats = (): LinkStats => ({
  readySince: null,
  reconnects: 0,
  txMessages: 0,
  txBytes: 0,
  rxMessages: 0,
  rxBytes: 0,
  rxChunks: 0,
  largestRxChunk: 0,
});

export class SessionError extends Error {}

interface MessageWaiter {
  match: (m: DashMessage) => boolean;
  resolve: (m: DashMessage) => void;
  reject: (e: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

/**
 * One connection to one DashIO device: handshake, command-list learning, command execution and
 * automatic reconnection after an unexpected link loss.
 *
 * Every connection attempt and every link loss bumps `generation`; operations started under an
 * older generation fail instead of sending to a newer link.
 */
export class Session {
  readonly events = new Emitter<SessionEvents>();
  readonly vocab = new CommandVocabulary();
  readonly options: SessionOptions;
  /** Received messages that are not part of the command or file-transfer protocols, per control ID. */
  readonly unhandled: UnhandledStore;
  state: SessionState = "idle";
  link: LinkInfo | null = null;
  who: WhoReply | null = null;
  /** From the device's FW_CAP text control; null until received on the current link. */
  firmwareCapabilities: FirmwareCapabilities | null = null;
  scanning = false;
  stats: LinkStats = emptyStats();

  private readonly seen = new Map<string, DeviceSeen>();
  private readonly framer = new LineFramer((n) => this.notice("error", `Dropped ${n} bytes without a newline`));
  private readonly queue = new OperationQueue();
  private readonly encoder = new TextEncoder();
  private waiters: MessageWaiter[] = [];
  private generation = 0;
  /** True once the current connection reached `ready`; only then does a link loss trigger reconnection. */
  private established = false;
  /** Incremented to cancel the running reconnection loop, if any. */
  private reconnectToken = 0;
  private unlisteners: Unlisten[] = [];

  private constructor(private readonly transport: Transport, options: Partial<SessionOptions>) {
    this.options = { ...DEFAULT_SESSION_OPTIONS, ...options };
    this.unhandled = new UnhandledStore(this.options.maxUnhandledPerControl);
  }

  static async create(transport: Transport, options: Partial<SessionOptions> = {}): Promise<Session> {
    const session = new Session(transport, options);
    session.unlisteners.push(
      await transport.onDevice((d) => session.onDevice(d)),
      await transport.onData((b) => session.onData(b)),
      await transport.onDisconnected((id) => session.onLinkLost(id)),
    );
    return session;
  }

  dispose(): void {
    this.unlisteners.forEach((u) => u());
    this.unlisteners = [];
    this.rejectWaiters(new SessionError("Session closed"));
  }

  /** Devices seen since the last scan started, in discovery order. */
  get devices(): DeviceSeen[] {
    return [...this.seen.values()];
  }

  async startScan(): Promise<void> {
    this.seen.clear();
    await this.transport.startScan();
    this.scanning = true;
  }

  async stopScan(): Promise<void> {
    if (!this.scanning) return;
    this.scanning = false;
    await this.transport.stopScan();
  }

  /** With `expectedDeviceId`, the connection is refused when the device answers with another DashIO `Device_ID`. */
  async connect(id: string, expectedDeviceId: string | null = null): Promise<void> {
    if (this.state !== "idle") throw new SessionError(`Cannot connect while ${this.state}`);
    this.scanning = false;
    this.stats = emptyStats();
    this.unhandled.clear(); // messages of an earlier device would mislead; a reconnection keeps them
    try {
      await this.establish(id, expectedDeviceId, false);
    } catch (e) {
      this.resetToIdle();
      throw e;
    }
  }

  async disconnect(): Promise<void> {
    this.reconnectToken++;
    this.generation++;
    this.rejectWaiters(new SessionError("Disconnected"));
    const linked = this.link !== null;
    this.resetToIdle();
    if (linked) await this.transport.disconnect();
  }

  /** Selects the service and command, sends the argument and presses CMDRUN. */
  async runCommand(service: string, command: string, argument: string): Promise<void> {
    this.requireReady();
    const value = sanitizeField(argument);
    const bytes = utf8Length(value);
    if (bytes > MAX_ARG_BYTES) throw new SessionError(`Argument is ${bytes} bytes; the limit is ${MAX_ARG_BYTES}`);
    if (!this.vocab.services.includes(service)) {
      throw new SessionError(`Unknown service "${service}". Services: ${this.vocab.services.join(", ")}`);
    }
    const known = this.vocab.lists.get(service);
    if (known && !known.includes(command)) {
      throw new SessionError(`Unknown command "${command}" for ${service}. Commands: ${known.join(", ")}`);
    }
    const gen = this.generation;
    await this.queue.run(async () => {
      this.assertGeneration(gen);
      const deviceId = this.who!.deviceId;
      if (this.usesCommandLine) {
        const line = [service, command, value].filter(Boolean).join(" ");
        await this.send(msg.text(deviceId, COMMAND_LINE_CONTROL, line), gen);
        return;
      }
      const commands = await this.selectService(service, gen);
      const index = commands.indexOf(command);
      if (index < 0) throw new SessionError(`Unknown command "${command}" for ${service}. Commands: ${commands.join(", ")}`);
      await sleep(this.options.commandGapMs);
      await this.send(msg.selector(deviceId, COMMAND_CONTROL, index), gen);
      await sleep(this.options.commandGapMs);
      await this.send(msg.text(deviceId, ARGUMENT_CONTROL, value), gen);
      await sleep(this.options.runGapMs);
      await this.send(msg.button(deviceId, RUN_CONTROL), gen);
    });
  }

  /** Sends an already validated DashIO message as is; needs a live link (any state but idle/reconnecting). */
  async sendCustom(message: string): Promise<void> {
    if (this.state === "idle") throw new SessionError("Not connected");
    if (this.state === "reconnecting" || !this.link) throw new SessionError("Reconnecting; message rejected");
    const gen = this.generation;
    await this.queue.run(() => this.send(message, gen));
  }

  /**
   * Sends one `TEXT` message for `controlId`; without `value` it carries no argument at all
   * (`\t<id>\tTEXT\t<control>\n`), which is different from an empty one. Needs a ready link;
   * goes through the same operation queue as commands, so it never interleaves with one.
   */
  async sendText(controlId: string, value?: string, options: SendTextOptions = {}): Promise<void> {
    this.requireReady();
    const gen = this.generation;
    const deviceId = this.who!.deviceId;
    await this.queue.run(async () => {
      if (options.skipIf?.()) return; // no longer wanted: do not spend a write on it
      await this.send(msg.text(deviceId, controlId, value), gen);
    });
  }

  /** True when the firmware accepts a whole command in the CMDLN text control. */
  get usesCommandLine(): boolean {
    return this.firmwareCapabilities?.fwVer != null;
  }

  /** Discards the cached lists, requests STATUS again and relearns every command list. */
  async refresh(): Promise<void> {
    this.requireReady();
    const gen = this.generation;
    await this.queue.run(async () => {
      this.assertGeneration(gen);
      this.vocab.clear();
      this.setState("learning");
      try {
        await this.requestStatus(gen);
        await this.learn(gen);
      } finally {
        if (gen === this.generation) this.setState("ready");
      }
    });
  }

  private async establish(id: string, expectedDeviceId: string | null, reconnecting: boolean): Promise<void> {
    const gen = ++this.generation;
    if (!reconnecting) this.setState("connecting");
    this.framer.reset();
    this.vocab.clear();
    this.who = null;
    this.setCapabilities(null);
    this.established = false;

    const link = await this.transport.connect(id);
    if (gen !== this.generation) {
      await this.transport.disconnect().catch(noop);
      throw new SessionError("Connection cancelled");
    }
    this.link = link;
    try {
      const whoReply = this.waitFor((m) => asWho(m) !== null, this.options.whoTimeoutMs, "WHO reply");
      await this.send(msg.who(), gen);
      const who = asWho(await whoReply)!;
      if (expectedDeviceId && who.deviceId !== expectedDeviceId) {
        throw new SessionError(`Expected device ${expectedDeviceId}, but ${who.deviceId} answered`);
      }
      this.who = who;

      const connected = this.waitFor(
        (m) => m.type === "CONNECT",
        this.options.connectTimeoutMs,
        "CONNECT reply (pairing may not have completed)",
      );
      await this.send(msg.connect(who.deviceId), gen);
      await connected;

      if (!reconnecting) this.setState("learning");
      await this.requestStatus(gen);
      await this.learn(gen);
      this.assertGeneration(gen);
      this.established = true;
      this.stats.readySince = Date.now();
      this.setState("ready");
    } catch (e) {
      if (gen === this.generation) {
        this.link = null;
        await this.transport.disconnect().catch(noop);
      }
      throw e;
    }
  }

  private async requestStatus(gen: number): Promise<void> {
    const serviceList = this.waitFor(
      (m) => {
        const sel = asSelector(m);
        return sel?.controlId === SERVICE_CONTROL && sel.items !== null;
      },
      this.options.statusTimeoutMs,
      `service list (${SERVICE_CONTROL}) in the STATUS reply`,
    );
    await this.send(msg.status(this.who!.deviceId), gen);
    await serviceList;
    // Let the current service's command list arrive before learning changes the selection.
    const current = this.vocab.selectedService;
    if (current) await this.vocab.waitForCommands(current, this.options.statusSettleMs).catch(noop);
  }

  private async learn(gen: number): Promise<void> {
    const deviceId = this.who!.deviceId;
    const result = await learnAllCommandLists(
      this.vocab,
      (service) => this.send(msg.selector(deviceId, SERVICE_CONTROL, this.vocab.services.indexOf(service)), gen),
      this.options.commandListTimeoutMs,
    );
    this.assertGeneration(gen);
    if (result.failed.length) this.notice("error", `No command list received for: ${result.failed.join(", ")}`);
  }

  private async selectService(service: string, gen: number): Promise<string[]> {
    const waiting = this.vocab.waitForCommands(service, this.options.commandListTimeoutMs);
    waiting.catch(noop);
    this.vocab.markSelected(service);
    await this.send(msg.selector(this.who!.deviceId, SERVICE_CONTROL, this.vocab.services.indexOf(service)), gen);
    return waiting;
  }

  private onLinkLost(id: string): void {
    if (this.state === "idle" || (this.link && this.link.id !== id)) return;
    const target = this.link?.id ?? id;
    const deviceId = this.who?.deviceId;
    const wasEstablished = this.established;
    this.generation++;
    this.link = null;
    this.rejectWaiters(new SessionError("Link lost"));
    if (wasEstablished && deviceId && this.state !== "reconnecting") {
      this.notice("error", "Link lost; reconnecting…");
      void this.reconnect(target, deviceId);
    }
  }

  private async reconnect(id: string, deviceId: string): Promise<void> {
    const token = ++this.reconnectToken;
    const cancelled = () => token !== this.reconnectToken;
    this.established = false;
    this.setState("reconnecting");
    const deadline = Date.now() + this.options.reconnectWindowMs;
    while (!cancelled() && Date.now() < deadline) {
      try {
        await this.waitForAdvertisement(id, deadline - Date.now());
        if (cancelled()) break;
        await this.establish(id, deviceId, true);
        this.stats.reconnects++;
        this.notice("info", "Reconnected");
        return;
      } catch {
        if (cancelled()) break;
        await sleep(Math.min(this.options.reconnectRetryMs, Math.max(0, deadline - Date.now())));
      }
    }
    this.scanning = false;
    await this.transport.stopScan().catch(noop);
    if (!cancelled()) {
      this.resetToIdle();
      this.notice("error", `Could not reconnect within ${this.options.reconnectWindowMs / 1000} s`);
    }
  }

  private async waitForAdvertisement(id: string, timeoutMs: number): Promise<void> {
    let off = noop as () => void;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const seen = new Promise<void>((resolve, reject) => {
      timer = setTimeout(() => reject(new SessionError("Device not seen")), timeoutMs);
      off = this.events.on("device", (d) => {
        if (d.id === id) resolve();
      });
    });
    try {
      await this.startScan();
      await seen;
    } finally {
      clearTimeout(timer);
      off();
    }
  }

  private onDevice(device: DeviceSeen): void {
    this.seen.set(device.id, device);
    this.events.emit("device", device);
  }

  private onData(bytes: Uint8Array): void {
    this.stats.rxChunks++;
    this.stats.rxBytes += bytes.length;
    this.stats.largestRxChunk = Math.max(this.stats.largestRxChunk, bytes.length);
    for (const line of this.framer.push(bytes)) this.handleLine(line);
  }

  private handleLine(line: string): void {
    this.events.emit("traffic", { direction: "rx", line, at: Date.now() });
    const m = parseLine(line);
    if (!m) return;
    this.stats.rxMessages++;

    const sel = asSelector(m);
    if (sel?.controlId === SERVICE_CONTROL) {
      this.vocab.applyServiceSelector(sel);
    } else if (sel?.controlId === COMMAND_CONTROL) {
      this.vocab.applyCommandSelector(sel);
    } else if (m.type === "TEXT" && m.fields[0] === FW_CAP_CONTROL) {
      const value = m.fields.slice(1).join("\t");
      const caps = parseFirmwareCapabilities(value);
      if (caps) this.setCapabilities(caps);
      else this.notice("error", `Ignoring invalid ${FW_CAP_CONTROL} value: ${value}`);
    } else if (m.type === "TEXT") {
      const controlId = m.fields[0] ?? "";
      this.events.emit("text", { controlId, value: m.fields.slice(1).join("\t") });
      if (!FILE_CONTROLS.includes(controlId)) this.keepUnhandled(m);
    } else {
      const log = asEventLog(m);
      if (log && OUTPUT_CONTROLS.includes(log.controlId)) {
        for (const entry of log.entries) {
          for (const text of entry.lines) this.events.emit("output", { text, color: entry.color });
        }
      } else if (!HANDSHAKE_TYPES.includes(m.type)) {
        this.keepUnhandled(m);
      }
    }

    const matched = this.waiters.filter((w) => w.match(m));
    this.waiters = this.waiters.filter((w) => !matched.includes(w));
    for (const w of matched) {
      clearTimeout(w.timer);
      w.resolve(m);
    }
  }

  private keepUnhandled(m: DashMessage): void {
    const controlId = m.fields[0];
    if (!controlId) return;
    const message: UnhandledMessage = { at: Date.now(), type: m.type, value: m.fields.slice(1).join("\t") };
    this.unhandled.add(controlId, message);
    this.events.emit("unhandled", { controlId, ...message });
  }

  private waitFor(match: (m: DashMessage) => boolean, timeoutMs: number, what: string): Promise<DashMessage> {
    const promise = new Promise<DashMessage>((resolve, reject) => {
      const waiter: MessageWaiter = {
        match,
        resolve,
        reject,
        timer: setTimeout(() => {
          this.waiters = this.waiters.filter((w) => w !== waiter);
          reject(new SessionError(`No ${what} within ${timeoutMs} ms`));
        }, timeoutMs),
      };
      this.waiters.push(waiter);
    });
    promise.catch(noop);
    return promise;
  }

  private rejectWaiters(error: Error): void {
    const waiters = this.waiters;
    this.waiters = [];
    for (const w of waiters) {
      clearTimeout(w.timer);
      w.reject(error);
    }
  }

  /**
   * Writes one message. The `tx` line is emitted when the write starts. A write that is slow is
   * reported (it is the one way to see a link that stops taking writes): once, while it is still
   * pending after `slowWriteMs`, and once more when it ends, with the time it took and, if it failed,
   * why. What a write can wait for depends on the link: a write without response only for the
   * system's "ready to send" signal (it is queued until then, on macOS), a write with response for the
   * device's acknowledgement.
   */
  private async send(text: string, gen: number): Promise<void> {
    this.assertGeneration(gen);
    this.events.emit("traffic", { direction: "tx", line: text.replace(/\n$/, ""), at: Date.now() });
    const bytes = this.encoder.encode(text);
    this.stats.txMessages++;
    this.stats.txBytes += bytes.length;

    const started = Date.now();
    const { slowWriteMs, writeTimeoutMs } = this.options;
    const describe = () => {
      const [, , type, control] = text.split("\t");
      const mode = this.link?.writeWithResponse ? "write with response" : "write without response";
      return `${type === "TEXT" && control ? control : (type ?? "message")}, ${bytes.length} bytes, ${mode}`;
    };
    const at = () => formatClock(Date.now());
    let slow = false;
    const slowTimer = setTimeout(() => {
      slow = true;
      const waiting = this.queue.pending - 1;
      this.notice(
        "warn",
        `${at()} Write not accepted after ${slowWriteMs} ms: ${describe()}${waiting > 0 ? `; ${waiting} more waiting behind it` : ""}`,
      );
    }, slowWriteMs);
    let timeoutTimer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<never>((_, reject) => {
      timeoutTimer = setTimeout(
        () => reject(new SessionError(`The device did not accept the message within ${writeTimeoutMs / 1000} s`)),
        writeTimeoutMs,
      );
    });
    try {
      await Promise.race([this.transport.write(bytes, { chunkDelayMs: this.options.chunkDelayMs }), timedOut]);
    } catch (e) {
      this.notice("warn", `${at()} Write failed after ${Date.now() - started} ms: ${describe()}: ${e instanceof Error ? e.message : String(e)}`);
      throw e;
    } finally {
      clearTimeout(slowTimer);
      clearTimeout(timeoutTimer);
    }
    if (slow) this.notice("warn", `${at()} Write accepted after ${Date.now() - started} ms: ${describe()}`);
  }

  private assertGeneration(gen: number): void {
    if (gen !== this.generation) throw new SessionError("The connection was lost or closed");
  }

  private requireReady(): void {
    if (this.state === "ready") return;
    if (this.state === "idle") throw new SessionError("Not connected");
    if (this.state === "reconnecting") throw new SessionError("Reconnecting; command rejected");
    throw new SessionError("Still connecting; try again when ready");
  }

  private setCapabilities(caps: FirmwareCapabilities | null): void {
    this.firmwareCapabilities = caps;
    this.events.emit("capabilities", caps);
  }

  private resetToIdle(): void {
    this.link = null;
    this.who = null;
    this.setCapabilities(null);
    this.established = false;
    this.vocab.clear();
    this.setState("idle");
  }

  private setState(state: SessionState): void {
    if (this.state === state) return;
    this.state = state;
    this.events.emit("state", state);
  }

  private notice(level: Notice["level"], text: string): void {
    this.events.emit("notice", { level, text });
  }
}
