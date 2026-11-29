import { describe, expect, it } from "vitest";
import { FlagStore, RAW_TRAFFIC_KEY } from "../persist/flag";
import type { KeyValueStorage } from "../persist/storage";
import { Session } from "../session/session";
import { SimulatedTransport } from "../transport/simulated";
import { TerminalController, type TerminalLine } from "./controller";

async function connected() {
  const device = new SimulatedTransport({ replyDelayMs: 1 });
  const session = await Session.create(device, { chunkDelayMs: 0, statusSettleMs: 30, commandListTimeoutMs: 100 });
  const lines: TerminalLine[] = [];
  const terminal = new TerminalController(
    session,
    { print: (l) => lines.push(l), clear: () => undefined, quit: () => undefined },
    30,
  );
  await terminal.submit("/scan");
  const deadline = Date.now() + 1500;
  while (session.devices.length === 0 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 2));
  await terminal.submit("/connect 1");
  await terminal.submit("/raw on");
  lines.length = 0;
  const traffic = () => lines.filter((l) => l.kind === "traffic").map((l) => l.text);
  const settle = () => new Promise((r) => setTimeout(r, 60));
  return { device, session, terminal, traffic, settle };
}

describe("/raw on timestamps", () => {
  it("starts every line with the time of day, HH:MM:SS.mmm, as of when it happened", async () => {
    const { session, traffic, settle } = await connected();
    const before = Date.now();
    await session.sendText("CMDSFQ");
    await settle();
    const after = Date.now();
    const lines = traffic();
    expect(lines.length).toBeGreaterThanOrEqual(2); // our message and the device's reply
    for (const line of lines) expect(line).toMatch(/^\d\d:\d\d:\d\d\.\d{3} (tx|rx) /);
    const toMs = (line: string) => {
      const [h, m, rest] = line.slice(0, 12).split(":");
      const [sec, ms] = rest.split(".");
      const d = new Date(before);
      d.setHours(+h, +m, +sec, +ms);
      return d.getTime();
    };
    for (const line of lines) {
      expect(toMs(line)).toBeGreaterThanOrEqual(before - 1);
      expect(toMs(line)).toBeLessThanOrEqual(after + 1);
    }
    expect(toMs(lines[0])).toBeLessThanOrEqual(toMs(lines[lines.length - 1]));
  });
});

describe("/raw on during a file upload", () => {
  it("shows every transfer message in full, except the data of blocks sent to the device", async () => {
    const { device, session, traffic, settle } = await connected();

    await session.sendText("CMDSFS", "/f.bin;123;U;10;0x00000000"); // starts the simulated device's reception
    await settle();
    await session.sendText("CMDSFB", `123;0;${"QUJDRA==".repeat(40)}`);
    await settle();
    await session.sendText("CMDSFQ");
    await session.sendText("CMDSFA", "123");
    await settle();

    const shown = traffic().join("\n");
    const id = device.options.deviceId;
    expect(shown).toContain(`tx  ⇥ ${id} ⇥ TEXT ⇥ CMDSFS ⇥ /f.bin;123;U;10;0x00000000`);
    expect(shown).toContain(`rx  ⇥ ${id} ⇥ TEXT ⇥ CMDSFB ⇥ 123;0;340`); // the device's request, unchanged
    expect(shown).toContain(`tx  ⇥ ${id} ⇥ TEXT ⇥ CMDSFB ⇥ 123;0;<data>`);
    expect(shown).not.toContain("QUJD");
    expect(shown).toMatch(new RegExp(`tx {2}⇥ ${id} ⇥ TEXT ⇥ CMDSFQ$`, "m")); // no argument after the control
    expect(shown).toContain(`tx  ⇥ ${id} ⇥ TEXT ⇥ CMDSFA ⇥ 123`);
    expect(shown).toMatch(/rx {2}⇥ .* ⇥ TEXT ⇥ CMDSFQ ⇥ (ABORTED|ERROR);123/); // the device's status reply
    device.fileReceiver.dispose();
  });

  it("does not treat a request whose maximum looks like data as a block", async () => {
    const { device, session, traffic, settle } = await connected();
    await session.sendText("CMDSFS", "/f.bin;55;U;10;0x00000000");
    await settle();
    expect(traffic().some((t) => t.includes("CMDSFB ⇥ 55;0;340"))).toBe(true);
    device.fileReceiver.dispose();
  });
});

function memory(): KeyValueStorage & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => void data.set(k, v),
    removeItem: (k) => void data.delete(k),
  };
}

async function terminalWith(storage: KeyValueStorage) {
  const session = await Session.create(new SimulatedTransport({ replyDelayMs: 1 }));
  const lines: TerminalLine[] = [];
  const terminal = new TerminalController(
    session,
    { print: (l) => lines.push(l), clear: () => undefined, quit: () => undefined },
    30,
    undefined,
    new FlagStore(storage, RAW_TRAFFIC_KEY),
  );
  return { terminal, lines, session };
}

describe("/raw is remembered from one run to the next", () => {
  it("starts off, and comes back on after /raw on", async () => {
    const storage = memory();
    const first = await terminalWith(storage);
    expect(first.terminal.showRaw).toBe(false);
    await first.terminal.submit("/raw on");
    expect(storage.data.get(RAW_TRAFFIC_KEY)).toBe("1");

    const second = await terminalWith(storage);
    expect(second.terminal.showRaw).toBe(true);
  });

  it("comes back off after /raw off", async () => {
    const storage = memory();
    const first = await terminalWith(storage);
    await first.terminal.submit("/raw on");
    await first.terminal.submit("/raw off");
    expect(storage.data.get(RAW_TRAFFIC_KEY)).toBe("0");
    expect((await terminalWith(storage)).terminal.showRaw).toBe(false);
  });

  it("shows the traffic straight away when it was left on", async () => {
    const storage = memory();
    new FlagStore(storage, RAW_TRAFFIC_KEY).save(true);
    const { terminal, lines, session } = await terminalWith(storage);
    await terminal.submit("/scan");
    const deadline = Date.now() + 1500;
    while (session.devices.length === 0 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 2));
    await terminal.submit("/connect 1"); // the handshake is the traffic
    expect(lines.some((l) => l.kind === "traffic" && l.text.includes("WHO"))).toBe(true);
  });

  it("does not save a wrong argument, and works without a store", async () => {
    const storage = memory();
    const { terminal, lines } = await terminalWith(storage);
    await terminal.submit("/raw maybe");
    expect(lines.some((l) => l.kind === "error")).toBe(true);
    expect(storage.data.has(RAW_TRAFFIC_KEY)).toBe(false);

    const session = await Session.create(new SimulatedTransport({ replyDelayMs: 1 }));
    const plain = new TerminalController(session, { print: () => undefined, clear: () => undefined, quit: () => undefined }, 30);
    await plain.submit("/raw on");
    expect(plain.showRaw).toBe(true);
  });
});
