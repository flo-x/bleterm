import type { FlagStore } from "../persist/flag";
import type { LastDevice, LastDeviceStore } from "../persist/lastDevice";
import type { History } from "./history";
import type { DeviceSeen } from "../transport/types";
import type { Session, SessionState } from "../session/session";
import { hideBlockData } from "../transfer/protocol";
import { formatClock } from "../util/clock";
import { connectionInfo } from "./info";
import { buildCustomMessage } from "./send";
import { completeInput, type Completion, parseInput } from "./parser";

export type LineKind = "input" | "output" | "info" | "warn" | "error" | "traffic";

export interface TerminalLine {
  kind: LineKind;
  text: string;
  /** For device output: DashIO colour name or hex code. */
  color?: string;
}

/** What the controller needs from the UI that hosts it. */
export interface TerminalHost {
  print(line: TerminalLine): void;
  clear(): void;
  quit(): void;
  /**
   * Asks a yes/no question; `signal` aborts it when it is no longer valid, and an empty answer means
   * `defaultYes` (default: no). Without this the controller never asks, so the last device is not
   * proposed at startup.
   */
  confirm?(question: string, signal: AbortSignal, defaultYes?: boolean): Promise<boolean>;
  /** The input history, for `/history`; the command reports that there is none when absent. */
  history?: Pick<History, "all" | "clear">;
}

export const SCAN_DURATION_MS = 10_000;

export const APP_COMMANDS: Record<string, { usage: string; help: string }> = {
  help: { usage: "/help", help: "Show this help" },
  scan: { usage: "/scan", help: "Scan for DashIO devices" },
  connect: { usage: "/connect [n]", help: "Connect to device n from the scan list" },
  disconnect: { usage: "/disconnect", help: "Disconnect from the device" },
  send: { usage: "/send <TYPE> [fields…]", help: 'Send a custom DashIO message with the fields you give, e.g. /send TEXT CMDLN "sys info"' },
  info: { usage: "/info", help: "Show connection details: MTU, device ID, traffic" },
  services: { usage: "/services", help: "List the device's services" },
  commands: { usage: "/commands <service>", help: "List the commands of a service" },
  refresh: { usage: "/refresh", help: "Reload the service and command lists from the device" },
  raw: { usage: "/raw on|off", help: "Show or hide raw protocol traffic, with the time of each message" },
  history: { usage: "/history [list|clear]", help: "Show the last typed lines (list [n|all], default 20), or clear the saved history" },
  clear: { usage: "/clear", help: "Clear the screen" },
  quit: { usage: "/quit", help: "Quit bleterm" },
};

/** Turns typed lines into session actions and session events into terminal lines. */
export class TerminalController {
  /** Whether raw protocol traffic is shown; kept between runs when a store is given. */
  showRaw: boolean;
  private lastState: SessionState = "idle";
  /** True while /disconnect runs, which scans by itself afterwards. */
  private disconnecting = false;
  private scanTimer: ReturnType<typeof setTimeout> | undefined;
  /** Devices already printed during the current scan. */
  private readonly listed = new Set<string>();
  private readonly offs: Array<() => void>;
  /** The remembered device the startup scan is looking for, until it is found or the scan ends. */
  private proposeFor: LastDevice | null = null;
  /** Aborts a pending question when the controller goes away. */
  private readonly abort = new AbortController();

  constructor(
    private readonly session: Session,
    private readonly host: TerminalHost,
    private readonly scanDurationMs = SCAN_DURATION_MS,
    private readonly lastDevices?: LastDeviceStore,
    private readonly rawSetting?: FlagStore,
  ) {
    this.showRaw = rawSetting?.load() ?? false;
    const ev = session.events;
    this.offs = [
      ev.on("device", (d) => {
        const n = session.devices.findIndex((x) => x.id === d.id) + 1;
        if (session.state === "idle" && !this.listed.has(d.id)) {
          this.listed.add(d.id);
          this.info(`[${n}] ${d.name || "(no name)"}  ${d.rssi ?? "?"} dBm`);
        }
        if (this.proposeFor?.id === d.id && session.state === "idle") void this.propose(this.proposeFor, d);
      }),
      ev.on("output", (o) => host.print({ kind: "output", text: o.text, color: o.color || undefined })),
      ev.on("notice", (n) => host.print({ kind: n.level, text: n.text })),
      ev.on("traffic", (t) => {
        if (this.showRaw) {
          // Data blocks sent to the device would fill the screen; every other message is shown whole.
          const shown = t.direction === "tx" ? hideBlockData(t.line) : t.line;
          const line = shown.replace(/\t/g, " ⇥ ");
          host.print({ kind: "traffic", text: `${formatClock(t.at)} ${t.direction} ${line}` });
        }
      }),
      ev.on("state", (s) => this.onState(s)),
    ];
  }

  dispose(): void {
    this.abort.abort();
    clearTimeout(this.scanTimer);
    this.offs.forEach((off) => off());
  }

  async submit(line: string): Promise<void> {
    this.host.print({ kind: "input", text: line });
    const input = parseInput(line);
    try {
      switch (input.kind) {
        case "empty":
          return;
        case "app":
          return await this.runApp(input.name, input.args, input.rest);
        case "incomplete":
          return this.error(`Missing command for "${input.service}". Usage: <service> <command> [argument]`);
        case "device":
          return await this.session.runCommand(input.service, input.command, input.argument);
      }
    } catch (e) {
      this.error(e instanceof Error ? e.message : String(e));
    }
  }

  complete(line: string): Completion {
    return completeInput(line, this.session.vocab, Object.keys(APP_COMMANDS));
  }

  private async runApp(name: string, args: string[], rest = ""): Promise<void> {
    const s = this.session;
    if (name === "scan" || name === "connect" || name === "disconnect") this.proposeFor = null;
    switch (name) {
      case "send":
        if (s.state === "idle") return this.error("Not connected");
        return await s.sendCustom(buildCustomMessage(rest, s.who?.deviceId ?? null));
      case "help":
        this.info("Device commands: <service> <command> [argument]   (Tab completes)");
        for (const c of Object.values(APP_COMMANDS)) this.info(`  ${c.usage.padEnd(22)} ${c.help}`);
        return;
      case "scan":
        if (s.state !== "idle") return this.error("Disconnect before scanning");
        return this.startScan();
      case "connect":
        return this.connect(args[0]);
      case "disconnect":
        if (s.state === "idle") return this.error("Not connected");
        this.disconnecting = true;
        try {
          await s.disconnect();
        } finally {
          this.disconnecting = false;
        }
        this.info("Disconnected");
        return this.startScanQuietly();
      case "info":
        for (const line of connectionInfo(s)) this.info(line);
        return;
      case "services":
        if (!s.vocab.services.length) return this.error("No services known; connect first");
        for (const svc of s.vocab.services) {
          const commands = s.vocab.lists.get(svc);
          this.info(`  ${svc.padEnd(16)} ${commands ? `${commands.length} commands` : "commands not learned"}`);
        }
        return;
      case "commands": {
        const svc = args[0];
        if (!svc) return this.error("Usage: /commands <service>");
        if (!s.vocab.services.includes(svc)) return this.error(`Unknown service "${svc}"`);
        const commands = s.vocab.lists.get(svc);
        return commands ? this.info(`  ${commands.join("  ")}`) : this.error(`Commands of "${svc}" not learned; try /refresh`);
      }
      case "refresh":
        await s.refresh();
        return this.info("Service and command lists reloaded");
      case "raw":
        if (args[0] !== "on" && args[0] !== "off") return this.error("Usage: /raw on|off");
        this.showRaw = args[0] === "on";
        this.rawSetting?.save(this.showRaw);
        return this.info(`Raw traffic ${this.showRaw ? "shown" : "hidden"}`);
      case "history":
        return this.history(args);
      case "clear":
        return this.host.clear();
      case "quit":
        return this.host.quit();
      default:
        return this.error(`Unknown command /${name}. Type /help`);
    }
  }

  private history(args: string[]): void {
    const history = this.host.history;
    if (!history) return this.error("There is no input history here");
    const usage = "Usage: /history [list [n|all] | clear]";
    const [sub = "list", count, ...extra] = args;
    if (extra.length) return this.error(usage);
    if (sub === "clear") {
      if (count !== undefined) return this.error(usage);
      const n = history.all.length;
      history.clear();
      return this.info(`History cleared (${n} line${n === 1 ? "" : "s"})`);
    }
    if (sub !== "list") return this.error(usage);
    let wanted = 20;
    if (count === "all") wanted = Infinity;
    else if (count !== undefined) {
      if (!/^\d+$/.test(count) || Number(count) < 1) return this.error(usage);
      wanted = Number(count);
    }
    const all = history.all;
    if (!all.length) return this.info("History is empty");
    const shown = all.slice(-wanted);
    const first = all.length - shown.length + 1;
    const width = String(all.length).length;
    shown.forEach((line, i) => this.info(`${String(first + i).padStart(width)}  ${line}`));
    if (shown.length < all.length) this.info(`(${all.length - shown.length} older lines not shown; /history list all)`);
  }

  private async connect(arg: string | undefined): Promise<void> {
    const s = this.session;
    if (s.state !== "idle") return this.error(`Already ${s.state}; /disconnect first`);
    const devices = s.devices;
    let device = devices.length === 1 && !arg ? devices[0] : undefined;
    if (arg) device = /^\d+$/.test(arg) ? devices[Number(arg) - 1] : devices.find((d) => d.id === arg || d.name === arg);
    if (!device) {
      return this.error(devices.length ? "Usage: /connect <n> (see the scan list)" : "No devices found; run /scan first");
    }
    await this.connectTo(device);
  }

  private async connectTo(device: DeviceSeen, expectedDeviceId: string | null = null): Promise<void> {
    clearTimeout(this.scanTimer);
    this.info(`Connecting to ${device.name || device.id}…`);
    await this.session.connect(device.id, expectedDeviceId);
  }

  private async finishScan(): Promise<void> {
    if (!this.session.scanning) return;
    await this.session.stopScan().catch(() => undefined);
    const n = this.session.devices.length;
    this.info(n ? `Scan finished: ${n} device(s). Type /connect <n>` : "Scan finished: no DashIO devices found");
    if (this.proposeFor) {
      this.info(`The last device, ${this.proposeFor.name || this.proposeFor.id}, was not found`);
      this.proposeFor = null;
    }
  }

  /** Scans for `scanDurationMs`, listing devices as they appear; used by /scan and the automatic scans. */
  async startScan(): Promise<void> {
    this.listed.clear();
    await this.session.startScan();
    this.info(`Scanning for DashIO devices for ${Math.round(this.scanDurationMs / 1000)} s…`);
    clearTimeout(this.scanTimer);
    this.scanTimer = setTimeout(() => void this.finishScan(), this.scanDurationMs);
  }

  /** Automatic scan: failures (e.g. Bluetooth off) are reported instead of thrown. */
  async startScanQuietly(): Promise<void> {
    try {
      await this.startScan();
    } catch (e) {
      this.error(`Could not start scanning: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  /**
   * Startup: scans, and if the remembered device shows up, offers to connect to it. It never
   * connects without being told to. Nothing is offered when there is nothing remembered, the
   * scan cannot start, or the UI cannot ask.
   */
  async startup(): Promise<void> {
    this.proposeFor = this.host.confirm ? (this.lastDevices?.load() ?? null) : null;
    await this.startScanQuietly();
    if (!this.session.scanning) this.proposeFor = null;
  }

  private async propose(last: LastDevice, device: DeviceSeen): Promise<void> {
    this.proposeFor = null;
    const name = last.name || last.id;
    // Enter alone connects: the user opened the app to use this device, and nothing is lost by it.
    const yes = await this.host.confirm?.(`The last device, ${name}, is here. Connect?`, this.abort.signal, true);
    if (!yes || this.abort.signal.aborted || this.session.state !== "idle") return;
    try {
      await this.connectTo(device, last.deviceId || null);
    } catch (e) {
      this.error(e instanceof Error ? e.message : String(e));
    }
  }

  private onState(state: SessionState): void {
    const s = this.session;
    const previous = this.lastState;
    this.lastState = state;
    // A failed automatic reconnection ends in idle; scan once its error notice has been printed.
    if (state === "idle" && previous === "reconnecting" && !this.disconnecting) {
      setTimeout(() => void this.startScanQuietly(), 0);
    }
    if (state === "learning") this.info("Learning command lists…");
    if (state === "ready" && s.who) {
      this.info(`Connected to ${s.who.deviceName} (${s.who.deviceId}). Services: ${s.vocab.services.join(", ")}`);
      if (s.link) {
        this.lastDevices?.save({ id: s.link.id, name: s.who.deviceName || s.link.name, deviceId: s.who.deviceId });
      }
    }
  }

  private info(text: string): void {
    this.host.print({ kind: "info", text });
  }

  private error(text: string): void {
    this.host.print({ kind: "error", text });
  }
}
