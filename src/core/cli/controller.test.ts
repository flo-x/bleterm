import { describe, expect, it } from "vitest";
import { Session, type SessionOptions } from "../session/session";
import { SimulatedTransport } from "../transport/simulated";
import { TerminalController, type TerminalLine } from "./controller";

async function setup(options: Partial<SessionOptions> = {}) {
  const device = new SimulatedTransport({ replyDelayMs: 1 });
  const session = await Session.create(device, {
    chunkDelayMs: 0,
    statusSettleMs: 30,
    commandListTimeoutMs: 100,
    ...options,
  });
  const lines: TerminalLine[] = [];
  const host = { print: (l: TerminalLine) => lines.push(l), clear: () => (lines.length = 0), quit: () => undefined };
  const terminal = new TerminalController(session, host);
  const texts = (kind: TerminalLine["kind"]) => lines.filter((l) => l.kind === kind).map((l) => l.text);
  const lastInfo = () => texts("info").slice(-1)[0];
  return { device, session, terminal, lines, texts, lastInfo };
}

const until = async (condition: () => boolean) => {
  const deadline = Date.now() + 1500;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error("Timed out");
    await new Promise((r) => setTimeout(r, 2));
  }
};

describe("TerminalController", () => {
  it("scans, connects to a listed device and runs a command", async () => {
    const { terminal, session, texts, lines, lastInfo } = await setup();
    await terminal.submit("/scan");
    await until(() => texts("info").some((t) => t.startsWith("[1] ")));
    expect(texts("info")).toContain("[1] DashIO_SIM  -50 dBm");

    await terminal.submit("/connect 1");
    expect(session.state).toBe("ready");
    expect(lastInfo()).toBe("Connected to DashIO_SIM (SIM:00:00:01). Services: sys, wifi, led");

    await terminal.submit("sys echo hello  world");
    await until(() => texts("output").length > 0);
    expect(texts("output")).toEqual(["hello  world"]);
    expect(lines.find((l) => l.kind === "input")?.text).toBe("/scan");
  });

  it("keeps scanning until the user connects", async () => {
    const { terminal, session, texts } = await setup();
    await terminal.submit("/scan");
    await until(() => texts("info").some((t) => t.startsWith("[1] ")));
    await new Promise((r) => setTimeout(r, 100)); // far beyond any fixed scan time the tests used
    expect(session.scanning).toBe(true);
    expect(texts("info").some((t) => t.startsWith("Scan finished"))).toBe(false);

    await terminal.submit("/connect 1");
    expect(session.scanning).toBe(false);
    expect(session.state).toBe("ready");
  });

  it("shows connection details with /info", async () => {
    const { terminal, texts } = await setup();
    await terminal.submit("/info");
    expect(texts("info")).toEqual(["Not connected. Type /scan, then /connect <n>"]);

    await terminal.submit("/scan");
    await until(() => texts("info").some((t) => t.startsWith("[1] ")));
    await terminal.submit("/connect 1");
    await terminal.submit("sys echo hello");
    await until(() => texts("output").length > 0);
    await terminal.submit("/info");
    const info = texts("info").join("\n");
    expect(info).toMatch(/State +ready, up \d+s, 0 reconnections/);
    expect(info).toMatch(/RSSI +-50 dBm/);
    expect(info).toMatch(/MTU +23 bytes \(max write 20 bytes\)/);
    expect(info).toMatch(/Device ID +SIM:00:00:01/);
    expect(info).toMatch(/Services +3 \(3 command lists learned\)/);
    expect(info).toMatch(/Sent +\d+ messages/);
    expect(info).toMatch(/notifications \(largest 20 bytes\)/);
  });

  it("sends whatever fields /send is given, without checking their number", async () => {
    const { terminal, device, texts } = await setup();
    await terminal.submit("/scan");
    await until(() => texts("info").some((t) => t.startsWith("[1] ")));
    await terminal.submit("/connect 1");
    device.received.length = 0;
    await terminal.submit("/send TEXT");
    await terminal.submit("/send STATUS extra");
    await terminal.submit("/send TEXT CMDSFQ");
    await terminal.submit('/send TEXT CMDSFQ ""');
    await terminal.submit("/send TEXT CMDARG a b c");
    expect(device.received).toEqual([
      "\tSIM:00:00:01\tTEXT",
      "\tSIM:00:00:01\tSTATUS\textra",
      "\tSIM:00:00:01\tTEXT\tCMDSFQ",
      "\tSIM:00:00:01\tTEXT\tCMDSFQ\t",
      "\tSIM:00:00:01\tTEXT\tCMDARG\ta\tb\tc",
    ]);
    expect(texts("error")).toEqual([]);
  });

  it("sends a validated custom message with /send", async () => {
    const { terminal, device, texts } = await setup();
    await terminal.submit("/send STATUS");
    expect(texts("error")).toEqual(["Not connected"]);

    await terminal.submit("/scan");
    await until(() => texts("info").some((t) => t.startsWith("[1] ")));
    await terminal.submit("/connect 1");
    device.received.length = 0;
    await terminal.submit('/send TEXT CMDARG "two words"');
    await terminal.submit("/send BOGUS X");
    expect(device.received).toEqual(["\tSIM:00:00:01\tTEXT\tCMDARG\ttwo words"]);
    expect(texts("error")[1]).toMatch(/^Unknown message type "BOGUS"/);
  });

  it("scans automatically after /disconnect, once", async () => {
    const { terminal, session, texts } = await setup();
    await terminal.startScan();
    await until(() => texts("info").some((t) => t.startsWith("[1] ")));
    await terminal.submit("/connect 1");
    const scans = () => texts("info").filter((t) => t.startsWith("Scanning for")).length;
    const before = scans();
    await terminal.submit("/disconnect");
    expect(session.state).toBe("idle");
    expect(session.scanning).toBe(true);
    await new Promise((r) => setTimeout(r, 20));
    expect(scans()).toBe(before + 1);
  });

  it("scans automatically when the reconnection gives up", async () => {
    const { terminal, session, device, texts } = await setup({ reconnectWindowMs: 200, reconnectRetryMs: 20 });
    await terminal.startScan();
    await until(() => texts("info").some((t) => t.startsWith("[1] ")));
    await terminal.submit("/connect 1");
    const before = texts("info").filter((t) => t.startsWith("Scanning for")).length;
    device.goOutOfRange();
    await until(() => texts("error").some((t) => t.startsWith("Could not reconnect")));
    await until(() => texts("info").filter((t) => t.startsWith("Scanning for")).length > before);
    expect(session.state).toBe("idle");
  });

  it("does not scan again when /disconnect cancels a reconnection", async () => {
    const { terminal, device, texts } = await setup();
    await terminal.startScan();
    await until(() => texts("info").some((t) => t.startsWith("[1] ")));
    await terminal.submit("/connect 1");
    device.goOutOfRange();
    const before = texts("info").filter((t) => t.startsWith("Scanning for")).length;
    await terminal.submit("/disconnect");
    await new Promise((r) => setTimeout(r, 30));
    expect(texts("info").filter((t) => t.startsWith("Scanning for")).length).toBe(before + 1);
  });

  it("rejects device commands while disconnected", async () => {
    const { terminal, texts } = await setup();
    await terminal.submit("sys info");
    expect(texts("error")).toEqual(["Not connected"]);
  });

  it("explains a missing command and unknown app commands", async () => {
    const { terminal, texts } = await setup();
    await terminal.submit("wifi");
    await terminal.submit("/bogus");
    expect(texts("error")).toEqual([
      'Missing command for "wifi". Usage: <service> <command> [argument]',
      "Unknown command /bogus. Type /help",
    ]);
  });

  it("lists services and commands, and shows raw traffic on request", async () => {
    const { terminal, texts, lines, lastInfo } = await setup();
    await terminal.submit("/scan");
    await until(() => texts("info").some((t) => t.startsWith("[1]")));
    await terminal.submit("/connect");
    await terminal.submit("/commands wifi");
    expect(lastInfo()).toBe("  scan  status");

    await terminal.submit("/raw on");
    await terminal.submit("led on");
    await until(() => lines.some((l) => l.kind === "traffic" && /^\d\d:\d\d:\d\d\.\d{3} rx/.test(l.text)));
    expect(texts("traffic")[0]).toMatch(/^\d\d:\d\d:\d\d\.\d{3} tx {2}⇥ SIM:00:00:01 ⇥ SLCTR ⇥ CMDSVC ⇥ 2$/);
  });
});
