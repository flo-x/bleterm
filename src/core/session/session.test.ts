import { describe, expect, it } from "vitest";
import { DEMO_SERVICES, SimulatedTransport, type SimulatorOptions } from "../transport/simulated";
import { Session, type DeviceOutput, type Notice, type SessionState } from "./session";

const FAST = {
  whoTimeoutMs: 200,
  connectTimeoutMs: 200,
  statusTimeoutMs: 200,
  statusSettleMs: 30,
  commandListTimeoutMs: 100,
  reconnectWindowMs: 400,
  reconnectRetryMs: 20,
  chunkDelayMs: 0,
  writeTimeoutMs: 100,
  slowWriteMs: 30,
};

async function waitUntil(condition: () => boolean, timeoutMs = 1500): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error("Timed out waiting for condition");
    await new Promise((r) => setTimeout(r, 2));
  }
}

async function setup(sim: Partial<SimulatorOptions> = {}) {
  const device = new SimulatedTransport({ replyDelayMs: 1, ...sim });
  const session = await Session.create(device, FAST);
  const states: SessionState[] = [];
  const notices: Notice[] = [];
  const output: DeviceOutput[] = [];
  session.events.on("state", (s) => states.push(s));
  session.events.on("notice", (n) => notices.push(n));
  session.events.on("output", (o) => output.push(o));
  return { device, session, states, notices, output };
}

async function connected(sim: Partial<SimulatorOptions> = {}) {
  const ctx = await setup(sim);
  await ctx.session.startScan();
  await waitUntil(() => ctx.session.devices.length > 0);
  await ctx.session.connect(ctx.device.options.id);
  return ctx;
}

describe("Session: connecting", () => {
  it("handshakes, learns every command list and becomes ready", async () => {
    const { session, states, device } = await connected();
    expect(states).toEqual(["connecting", "learning", "ready"]);
    expect(session.who?.deviceId).toBe(device.options.deviceId);
    expect(Object.fromEntries(session.vocab.lists)).toEqual(DEMO_SERVICES);
    expect(session.vocab.selectedService).toBe("sys");
  });

  it("returns to idle and disconnects when the device does not answer WHO", async () => {
    const ctx = await setup({ ignore: ["WHO"] });
    await ctx.session.startScan();
    await waitUntil(() => ctx.session.devices.length > 0);
    await expect(ctx.session.connect(ctx.device.options.id)).rejects.toThrow("No WHO reply within 200 ms");
    expect(ctx.session.state).toBe("idle");
    expect(ctx.device.connected).toBe(false);
  });

  it("reports pending pairing when CONNECT is not acknowledged", async () => {
    const ctx = await setup({ ignore: ["CONNECT"] });
    await ctx.session.startScan();
    await waitUntil(() => ctx.session.devices.length > 0);
    await expect(ctx.session.connect(ctx.device.options.id)).rejects.toThrow(/pairing may not have completed/);
  });
});

describe("Session: running commands", () => {
  it("sends service, command, argument and run, and emits the coloured output", async () => {
    const { session, device, output } = await connected();
    device.received.length = 0;

    await session.runCommand("wifi", "scan", "");
    await waitUntil(() => output.length === 4);

    expect(device.received).toEqual([
      "\tSIM:00:00:01\tSLCTR\tCMDSVC\t1",
      "\tSIM:00:00:01\tSLCTR\tCMDCMD\t0",
      "\tSIM:00:00:01\tTEXT\tCMDARG\t",
      "\tSIM:00:00:01\tBTTN\tCMDRUN",
    ]);
    expect(output).toEqual([
      { text: "3 networks", color: "" },
      { text: "home     -48 dBm", color: "blue" },
      { text: "office   -63 dBm", color: "blue" },
      { text: "guest    -88 dBm (weak)", color: "red" },
    ]);
  });

  it("sends the argument with tabs and newlines replaced, spaces and quotes kept", async () => {
    const { session, output } = await connected();
    await session.runCommand("sys", "echo", 'say "hi"\tthere\nnow ');
    await waitUntil(() => output.length === 1);
    expect(output[0].text).toBe('say "hi" there now ');
  });

  it("rejects an argument over 1024 UTF-8 bytes without sending anything", async () => {
    const { session, device } = await connected();
    device.received.length = 0;
    await expect(session.runCommand("sys", "echo", "€".repeat(342))).rejects.toThrow(/1026 bytes/);
    expect(device.received).toEqual([]);
  });

  it("rejects unknown services and commands without sending anything", async () => {
    const { session, device } = await connected();
    device.received.length = 0;
    await expect(session.runCommand("nope", "x", "")).rejects.toThrow(/Unknown service "nope"/);
    await expect(session.runCommand("sys", "nope", "")).rejects.toThrow(/Unknown command "nope"/);
    expect(device.received).toEqual([]);
  });

  it("rejects commands when not connected", async () => {
    const { session } = await setup();
    await expect(session.runCommand("sys", "info", "")).rejects.toThrow("Not connected");
  });
});

describe("Session: firmware capabilities", () => {
  const CAPS = '{"fw_ver": "1.0.0", "hasSetLayout":1}';

  it("keeps FW_CAP and sends a whole command in the CMDLN text control when fw_ver is set", async () => {
    const { session, device, output } = await connected({ firmwareCapabilities: CAPS });
    expect(session.firmwareCapabilities).toEqual({
      fwVer: "1.0.0",
      hasSetLayout: true,
      fileCompression: null,
      raw: { fw_ver: "1.0.0", hasSetLayout: 1 },
    });
    device.received.length = 0;

    await session.runCommand("sys", "echo", "a\tb  c");
    await session.runCommand("wifi", "scan", "");
    await waitUntil(() => output.length === 5);
    expect(device.received).toEqual([
      "\tSIM:00:00:01\tTEXT\tCMDLN\tsys echo a b  c",
      "\tSIM:00:00:01\tTEXT\tCMDLN\twifi scan",
    ]);
    expect(output[0].text).toBe("a b  c");
  });

  it("keeps the four-message sequence when fw_ver is null", async () => {
    const { session, device } = await connected({ firmwareCapabilities: '{"fw_ver": null, "hasSetLayout": 1}' });
    expect(session.firmwareCapabilities?.hasSetLayout).toBe(true);
    device.received.length = 0;
    await session.runCommand("wifi", "scan", "");
    expect(device.received.map((l) => l.split("\t")[3])).toEqual(["CMDSVC", "CMDCMD", "CMDARG", "CMDRUN"]);
  });

  it("reports an invalid FW_CAP value and ignores it", async () => {
    const { session, notices } = await connected({ firmwareCapabilities: "not json" });
    expect(session.firmwareCapabilities).toBeNull();
    expect(notices.map((n) => n.text)).toContain("Ignoring invalid FW_CAP value: not json");
  });

  it("forgets the capabilities on disconnect", async () => {
    const { session } = await connected({ firmwareCapabilities: CAPS });
    await session.disconnect();
    expect(session.firmwareCapabilities).toBeNull();
    expect(session.usesCommandLine).toBe(false);
  });
});

describe("Session: link loss", () => {
  it("reconnects when the device comes back within the window", async () => {
    const { session, device, notices, states } = await connected();
    device.goOutOfRange();
    expect(session.state).toBe("reconnecting");
    await expect(session.runCommand("sys", "info", "")).rejects.toThrow("Reconnecting; command rejected");

    setTimeout(() => device.comeBackInRange(), 60);
    await waitUntil(() => session.state === "ready");

    expect(notices.map((n) => n.text)).toEqual(["Link lost; reconnecting…", "Reconnected"]);
    expect(states.slice(-2)).toEqual(["reconnecting", "ready"]);
    expect(session.vocab.lists.size).toBe(3);
  });

  it("gives up and returns to idle after the reconnection window", async () => {
    const { session, device, notices } = await connected();
    device.goOutOfRange();
    await waitUntil(() => session.state === "idle", 1000);
    expect(notices[notices.length - 1]).toEqual({ level: "error", text: "Could not reconnect within 0.4 s" });
    expect(session.who).toBeNull();
  });

  it("does not attach to a different device that answers with another ID", async () => {
    const { session, device } = await connected();
    device.goOutOfRange();
    device.options.deviceId = "OTHER";
    device.comeBackInRange();
    await waitUntil(() => session.state === "idle", 1000);
    expect(device.connected).toBe(false);
  });

  it("stops reconnecting when the user disconnects", async () => {
    const { session, device } = await connected();
    device.goOutOfRange();
    await session.disconnect();
    device.comeBackInRange();
    await new Promise((r) => setTimeout(r, 100));
    expect(session.state).toBe("idle");
    expect(device.connected).toBe(false);
  });

  it("does not reconnect after an explicit disconnect", async () => {
    const { session, device } = await connected();
    await session.disconnect();
    expect(session.state).toBe("idle");
    expect(device.connected).toBe(false);
  });
});

describe("Session: command pacing", () => {
  it("pauses between the command messages, longer before CMDRUN", async () => {
    const { session } = await connected();
    const sent: Array<{ control: string; at: number }> = [];
    session.events.on("traffic", (t) => {
      if (t.direction === "tx") sent.push({ control: t.line.split("\t")[3], at: performance.now() });
    });
    await session.runCommand("wifi", "scan", "");
    expect(sent.map((s) => s.control)).toEqual(["CMDSVC", "CMDCMD", "CMDARG", "CMDRUN"]);
    const gap = (i: number) => sent[i].at - sent[i - 1].at;
    expect(gap(1)).toBeGreaterThanOrEqual(19);
    expect(gap(2)).toBeGreaterThanOrEqual(19);
    expect(gap(3)).toBeGreaterThanOrEqual(39);
  });
});

describe("Session: a write that never finishes", () => {
  it("fails after the write timeout instead of blocking every message behind it", async () => {
    const { session, device } = await connected();
    const write = device.write.bind(device);
    let stuck = true;
    device.write = (bytes, options) => (stuck ? new Promise(() => undefined) : write(bytes, options));
    const started = Date.now();
    await expect(session.sendText("CMDSFB", "1;0;<data>")).rejects.toThrow(/did not accept the message within/);
    expect(Date.now() - started).toBeLessThan(1000);
    // The queue is free again: a later message goes through once the link works.
    stuck = false;
    device.received.length = 0;
    await session.sendText("CMDSFQ");
    expect(device.received).toEqual(["\tSIM:00:00:01\tTEXT\tCMDSFQ"]);
  });

  it("lets a user command wait only as long as the stuck write", async () => {
    const { session, device } = await connected();
    const write = device.write.bind(device);
    let stuck = true;
    device.write = (bytes, options) => (stuck ? new Promise(() => undefined) : write(bytes, options));
    const first = session.sendText("CMDSFB", "1;0;<data>").catch((e: Error) => e);
    const second = session.runCommand("sys", "echo", "hi");
    await new Promise((r) => setTimeout(r, 10)); // the first write has started and is stuck
    stuck = false; // later writes work
    expect(await first).toBeInstanceOf(Error);
    await expect(second).resolves.toBeUndefined();
  });
});

describe("Session: slow writes are reported", () => {
  const slowNotices = (notices: Notice[]) => notices.filter((n) => n.level === "warn").map((n) => n.text);

  it("says nothing about a write that is quick", async () => {
    const { session, notices } = await connected();
    notices.length = 0;
    await session.sendText("CMDSFQ");
    expect(slowNotices(notices)).toEqual([]);
  });

  it("reports a write that is still pending, and again when it is accepted", async () => {
    const { session, device, notices } = await connected();
    const write = device.write.bind(device);
    device.write = async (bytes, options) => {
      await new Promise((r) => setTimeout(r, 60));
      return write(bytes, options);
    };
    notices.length = 0;
    await session.sendText("CMDSFB", "1;0;<data>");
    const lines = slowNotices(notices);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(/^\d\d:\d\d:\d\d\.\d{3} Write not accepted after 30 ms: CMDSFB, \d+ bytes, write without response$/);
    expect(lines[1]).toMatch(/Write accepted after \d+ ms: CMDSFB/);
  });

  it("reports a write that fails, and how many messages wait behind it", async () => {
    const { session, device, notices } = await connected();
    device.write = () => new Promise(() => undefined);
    notices.length = 0;
    const first = session.sendText("CMDSFB", "1;0;<data>").catch((e: Error) => e);
    const second = session.sendText("CMDSFQ").catch((e: Error) => e);
    await first;
    const lines = slowNotices(notices);
    expect(lines[0]).toMatch(/CMDSFB, \d+ bytes, write without response; 1 more waiting behind it$/);
    expect(lines[1]).toMatch(/Write failed after \d+ ms: CMDSFB.*did not accept the message within/);
    await second;
  });
});

describe("Session: sendText with skipIf", () => {
  it("checks skipIf when the message's turn comes, and drops it unsent", async () => {
    const { session, device } = await connected();
    const write = device.write.bind(device);
    let stuck = true;
    device.write = (bytes, options) => (stuck ? new Promise(() => undefined) : write(bytes, options));
    let stale = false;
    const first = session.sendText("CMDSFB", "1;0;<data>").catch((e: Error) => e);
    const second = session.sendText("CMDSFB", "1;75;<data>", { skipIf: () => stale });
    const third = session.sendText("CMDSFB", "1;150;<data>", { skipIf: () => false });
    await new Promise((r) => setTimeout(r, 10)); // the first write is stuck, the others wait
    stale = true; // the upload ended meanwhile
    stuck = false; // the link works again, after the first write's timeout
    device.received.length = 0;
    expect(await first).toBeInstanceOf(Error);
    await expect(second).resolves.toBeUndefined();
    await expect(third).resolves.toBeUndefined();
    expect(device.received).toEqual(["\tSIM:00:00:01\tTEXT\tCMDSFB\t1;150;<data>"]);
  });
});

