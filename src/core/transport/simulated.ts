import { encodeMessage, msg, parseLine } from "../protocol/codec";
import { LineFramer } from "../protocol/framer";
import {
  ARGUMENT_CONTROL,
  COMMAND_CONTROL,
  COMMAND_LINE_CONTROL,
  FW_CAP_CONTROL,
  OUTPUT_CONTROL,
  RUN_CONTROL,
  SERVICE_CONTROL,
} from "../session/controls";
import { SimulatedFileReceiver, type ReceiverOptions } from "../transfer/simReceiver";
import type { DeviceSeen, LinkInfo, Transport, Unlisten, WriteOptions, WriteReport } from "./types";

export interface SimulatedOutput {
  color?: string;
  lines: string[];
}

export interface SimulatorOptions {
  /** Platform BLE identifier. */
  id: string;
  name: string;
  /** DashIO Device_ID returned in the WHO reply. */
  deviceId: string;
  services: Record<string, string[]>;
  mtu: number;
  replyDelayMs: number;
  /** Message types the device does not answer, e.g. ["CONNECT"] to simulate pairing that never completes. */
  ignore: string[];
  /** JSON sent as the FW_CAP text control in the STATUS reply; null for firmware without it. */
  firmwareCapabilities: string | null;
  run: (service: string, command: string, argument: string) => SimulatedOutput[];
  /** Behaviour of the file-receiving side of the device (block size, message loss, failures). */
  fileTransfer: Partial<ReceiverOptions>;
}

export const DEMO_SERVICES: Record<string, string[]> = {
  sys: ["info", "echo", "uptime"],
  wifi: ["scan", "status"],
  led: ["on", "off", "blink"],
};

function demoRun(service: string, command: string, argument: string): SimulatedOutput[] {
  if (service === "sys" && command === "echo") return [{ lines: [argument] }];
  if (service === "sys" && command === "info") {
    return [{ color: "#7EE787", lines: ["bleterm simulator", "firmware 1.0"] }];
  }
  if (service === "wifi" && command === "scan") {
    return [
      { lines: ["3 networks"] },
      { color: "blue", lines: ["home     -48 dBm", "office   -63 dBm"] },
      { color: "red", lines: ["guest    -88 dBm (weak)"] },
    ];
  }
  return [{ lines: [`${service} ${command}${argument ? ` ${argument}` : ""}: ok`] }];
}

/**
 * In-memory DashIO device implementing `Transport`, for tests and for UI development without
 * hardware. Like the DashIO Arduino firmware, it sends a command list only when the service
 * selection changes, and splits its messages into MTU-sized notification chunks.
 */
export class SimulatedTransport implements Transport {
  readonly options: SimulatorOptions;
  /** Whether the device is in range (advertising and connectable). */
  available = true;
  connected = false;
  /** Every line received from the app, for assertions in tests. */
  readonly received: string[] = [];
  /** The device's side of the file-transfer protocol; completed files are in `fileReceiver.files`. */
  readonly fileReceiver: SimulatedFileReceiver;

  private scanning = false;
  private selectedService = 0;
  private selectedCommand = 0;
  private argument = "";
  private readonly framer = new LineFramer();
  private deviceListeners: Array<(d: DeviceSeen) => void> = [];
  private dataListeners: Array<(b: Uint8Array) => void> = [];
  private disconnectListeners: Array<(id: string) => void> = [];

  constructor(options: Partial<SimulatorOptions> = {}) {
    this.options = {
      id: "sim-1",
      name: "DashIO_SIM",
      deviceId: "SIM:00:00:01",
      services: DEMO_SERVICES,
      mtu: 23,
      replyDelayMs: 5,
      ignore: [],
      firmwareCapabilities: null,
      run: demoRun,
      fileTransfer: {},
      ...options,
    };
    this.fileReceiver = new SimulatedFileReceiver(
      (controlId, payload) => this.reply(encodeMessage(this.options.deviceId, "TEXT", [controlId, payload])),
      this.options.fileTransfer,
    );
  }

  private get serviceNames(): string[] {
    return Object.keys(this.options.services);
  }

  async startScan(): Promise<void> {
    this.scanning = true;
    this.advertise();
  }

  async stopScan(): Promise<void> {
    this.scanning = false;
  }

  async connect(id: string): Promise<LinkInfo> {
    await new Promise((r) => setTimeout(r, this.options.replyDelayMs));
    if (!this.available || id !== this.options.id) throw new Error(`Device ${id} is not reachable`);
    if (this.connected) throw new Error("Already connected");
    this.connected = true;
    this.scanning = false;
    this.framer.reset();
    const { name, mtu } = this.options;
    return {
      id,
      name,
      mtu,
      maxWrite: mtu - 3,
      writeWithResponse: false,
      notifyUuid: "simulated",
      writeUuid: "simulated",
      properties: "simulated",
    };
  }

  async disconnect(): Promise<void> {
    this.connected = false;
  }

  async write(bytes: Uint8Array, options: WriteOptions = {}): Promise<WriteReport> {
    if (!this.connected) throw new Error("Not connected");
    for (const line of this.framer.push(bytes)) this.handle(line);
    const max = this.options.mtu - 3;
    const chunkSize = Math.min(options.chunkSize ?? max, max);
    return { bytes: bytes.length, chunks: Math.ceil(bytes.length / chunkSize), chunkSize, elapsedMs: 0 };
  }

  onDevice(cb: (device: DeviceSeen) => void): Promise<Unlisten> {
    return this.listen(this.deviceListeners, cb);
  }

  onData(cb: (bytes: Uint8Array) => void): Promise<Unlisten> {
    return this.listen(this.dataListeners, cb);
  }

  onDisconnected(cb: (id: string) => void): Promise<Unlisten> {
    return this.listen(this.disconnectListeners, cb);
  }

  /** The device goes out of range: the link drops and it stops advertising. */
  goOutOfRange(): void {
    this.available = false;
    if (this.connected) {
      this.connected = false;
      this.disconnectListeners.forEach((cb) => cb(this.options.id));
    }
  }

  /** The device comes back in range and advertises again. */
  comeBackInRange(): void {
    this.available = true;
    this.advertise();
  }

  private listen<T>(list: Array<(v: T) => void>, cb: (v: T) => void): Promise<Unlisten> {
    list.push(cb);
    return Promise.resolve(() => {
      const i = list.indexOf(cb);
      if (i >= 0) list.splice(i, 1);
    });
  }

  private advertise(): void {
    if (!this.scanning || !this.available) return;
    const { id, name } = this.options;
    setTimeout(() => {
      if (this.scanning && this.available) {
        this.deviceListeners.forEach((cb) => cb({ id, name, rssi: -50, dashioService: true }));
      }
    }, this.options.replyDelayMs);
  }

  private handle(line: string): void {
    this.received.push(line);
    const m = parseLine(line);
    if (!m || this.options.ignore.includes(m.type)) return;
    const { deviceId, name } = this.options;
    switch (m.type) {
      case "WHO":
        return this.reply(encodeMessage(deviceId, "WHO", ["SIM", name]));
      case "CONNECT":
        return this.reply(msg.connect(deviceId));
      case "STATUS":
        if (this.options.firmwareCapabilities !== null) {
          this.reply(encodeMessage(deviceId, "TEXT", [FW_CAP_CONTROL, this.options.firmwareCapabilities]));
        }
        this.reply(encodeMessage(deviceId, "SLCTR", [SERVICE_CONTROL, String(this.selectedService), ...this.serviceNames]));
        return this.replyCommandList();
      case "SLCTR":
        return this.onSelector(m.fields[0], Number(m.fields[1]));
      case "TEXT":
        if (m.fields[0]?.startsWith("CMDSF")) this.fileReceiver.handle(m.fields[0], m.fields[1] ?? "");
        if (m.fields[0] === ARGUMENT_CONTROL) this.argument = m.fields[1] ?? "";
        if (m.fields[0] === COMMAND_LINE_CONTROL && this.options.firmwareCapabilities !== null) {
          this.runLine(m.fields[1] ?? "");
        }
        return;
      case "BTTN":
        if (m.fields[0] === RUN_CONTROL) this.runSelected();
        return;
    }
  }

  private runLine(line: string): void {
    const match = /^(\S+) (\S+)(?: (.*))?$/.exec(line);
    if (match) this.replyOutput(this.options.run(match[1], match[2], match[3] ?? ""));
  }

  private onSelector(control: string, index: number): void {
    if (control === SERVICE_CONTROL) {
      const changed = index !== this.selectedService;
      this.selectedService = index;
      if (changed) {
        this.selectedCommand = 0;
        this.replyCommandList();
      }
    } else if (control === COMMAND_CONTROL) {
      this.selectedCommand = index;
    }
  }

  private replyCommandList(): void {
    const commands = this.options.services[this.serviceNames[this.selectedService]] ?? [];
    this.reply(encodeMessage(this.options.deviceId, "SLCTR", [COMMAND_CONTROL, String(this.selectedCommand), ...commands]));
  }

  private runSelected(): void {
    const service = this.serviceNames[this.selectedService] ?? "";
    const command = this.options.services[service]?.[this.selectedCommand] ?? "";
    this.replyOutput(this.options.run(service, command, this.argument));
  }

  private replyOutput(outputs: SimulatedOutput[]): void {
    for (const out of outputs) {
      this.reply(encodeMessage(this.options.deviceId, "LOG", [OUTPUT_CONTROL, "", out.color ?? "", ...out.lines]));
    }
  }

  private reply(text: string): void {
    const bytes = new TextEncoder().encode(text);
    const size = this.options.mtu - 3;
    setTimeout(() => {
      for (let i = 0; i < bytes.length && this.connected; i += size) {
        const chunk = bytes.slice(i, i + size);
        this.dataListeners.forEach((cb) => cb(chunk));
      }
    }, this.options.replyDelayMs);
  }
}
