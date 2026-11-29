import { describe, expect, it } from "vitest";
import { LastDeviceStore, type LastDevice } from "../persist/lastDevice";
import type { KeyValueStorage } from "../persist/storage";
import { Session } from "../session/session";
import { SimulatedTransport, type SimulatorOptions } from "../transport/simulated";
import { TerminalController, type TerminalHost, type TerminalLine } from "./controller";

const REMEMBERED: LastDevice = { id: "sim-1", name: "DashIO_SIM", deviceId: "SIM:00:00:01" };

function memory(): KeyValueStorage {
  const data = new Map<string, string>();
  return {
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => void data.set(k, v),
    removeItem: (k) => void data.delete(k),
  };
}

interface Options {
  remembered?: LastDevice | null;
  /** Answer to the proposal; `undefined` for a host that cannot ask. */
  answer?: boolean;
  device?: Partial<SimulatorOptions>;
  withStore?: boolean;
}

async function setup({ remembered = REMEMBERED, answer, device, withStore = true }: Options = {}) {
  const transport = new SimulatedTransport({ replyDelayMs: 1, ...device });
  const session = await Session.create(transport, {
    chunkDelayMs: 0,
    statusSettleMs: 30,
    commandListTimeoutMs: 100,
    whoTimeoutMs: 100,
  });
  const lines: TerminalLine[] = [];
  const questions: string[] = [];
  const host: TerminalHost = {
    print: (l) => lines.push(l),
    clear: () => undefined,
    quit: () => undefined,
  };
  /** The `defaultYes` argument of each question asked. */
  const defaults: Array<boolean | undefined> = [];
  if (answer !== undefined) {
    host.confirm = async (question, _signal, defaultYes) => {
      questions.push(question);
      defaults.push(defaultYes);
      return answer;
    };
  }
  const store = new LastDeviceStore(memory());
  if (remembered) store.save(remembered);
  const terminal = new TerminalController(session, host, 30, withStore ? store : undefined);
  const texts = (kind: TerminalLine["kind"]) => lines.filter((l) => l.kind === kind).map((l) => l.text);
  return { session, terminal, store, questions, defaults, texts };
}

const until = async (condition: () => boolean) => {
  const deadline = Date.now() + 1500;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error("Timed out");
    await new Promise((r) => setTimeout(r, 2));
  }
};

const scanFinished = (texts: (k: TerminalLine["kind"]) => string[]) => () =>
  texts("info").some((t) => t.startsWith("Scan finished"));

describe("remembering the last device", () => {
  it("saves the device once the connection is ready", async () => {
    const { terminal, store, texts } = await setup({ remembered: null });
    await terminal.submit("/scan");
    await until(scanFinished(texts));
    expect(store.load()).toBeNull();
    await terminal.submit("/connect 1");
    expect(store.load()).toEqual(REMEMBERED);
  });

  it("does not save a device whose connection failed", async () => {
    const { terminal, store, texts, session } = await setup({ remembered: null, device: { ignore: ["WHO"] } });
    await terminal.submit("/scan");
    await until(scanFinished(texts));
    await terminal.submit("/connect 1");
    expect(session.state).toBe("idle");
    expect(store.load()).toBeNull();
  });
});

describe("proposing the last device at startup", () => {
  it("asks when the remembered device is found, and connects on yes", async () => {
    const { terminal, session, questions } = await setup({ answer: true });
    await terminal.startup();
    await until(() => session.state === "ready");
    expect(questions).toHaveLength(1);
    expect(questions[0]).toContain("DashIO_SIM");
  });

  it("makes yes the default answer: Enter alone connects", async () => {
    const { terminal, defaults } = await setup({ answer: true });
    await terminal.startup();
    await until(() => defaults.length > 0);
    expect(defaults).toEqual([true]);
  });

  it("stays idle on no", async () => {
    const { terminal, session, questions, texts } = await setup({ answer: false });
    await terminal.startup();
    await until(scanFinished(texts));
    expect(questions).toHaveLength(1);
    expect(session.state).toBe("idle");
  });

  it("asks once even though the device is seen repeatedly", async () => {
    const { terminal, questions, texts } = await setup({ answer: false });
    await terminal.startup();
    await until(scanFinished(texts));
    expect(questions).toHaveLength(1);
  });

  it("says so, and does not ask, when the remembered device is not around", async () => {
    const { terminal, questions, texts } = await setup({
      answer: true,
      remembered: { id: "elsewhere", name: "DashIO_gone", deviceId: "X" },
    });
    await terminal.startup();
    await until(() => texts("info").some((t) => t.includes("DashIO_gone, was not found")));
    expect(questions).toHaveLength(0);
    expect(texts("info").join("\n")).toContain("[1] DashIO_SIM"); // the scan list is still shown
  });

  it("does nothing special when nothing is remembered", async () => {
    const { terminal, questions, texts, session } = await setup({ answer: true, remembered: null });
    await terminal.startup();
    await until(scanFinished(texts));
    expect(questions).toHaveLength(0);
    expect(session.state).toBe("idle");
    expect(texts("info").join("\n")).not.toContain("was not found");
  });

  it("does not ask without a store, or when the host cannot ask", async () => {
    for (const options of [{ answer: true, withStore: false }, { answer: undefined }]) {
      const { terminal, questions, texts, session } = await setup(options);
      await terminal.startup();
      await until(scanFinished(texts));
      expect(questions).toHaveLength(0);
      expect(session.state).toBe("idle");
    }
  });

  it("drops the proposal when the user starts a scan or connects by hand first", async () => {
    const { terminal, questions, texts } = await setup({ answer: true });
    await terminal.startup();
    await terminal.submit("/scan");
    await until(scanFinished(texts));
    expect(questions).toHaveLength(0);
    expect(texts("info").join("\n")).not.toContain("was not found");
  });

  it("reports a failed connection after the user said yes", async () => {
    const { terminal, session, texts } = await setup({ answer: true, device: { ignore: ["WHO"] } });
    await terminal.startup();
    await until(() => texts("error").length > 0);
    expect(session.state).toBe("idle");
  });

  it("refuses a device that answers with another Device_ID than the remembered one", async () => {
    const { terminal, session, texts } = await setup({
      answer: true,
      remembered: { ...REMEMBERED, deviceId: "SOMETHING:ELSE" },
    });
    await terminal.startup();
    await until(() => texts("error").length > 0);
    expect(texts("error")[0]).toContain("Expected device SOMETHING:ELSE, but SIM:00:00:01 answered");
    expect(session.state).toBe("idle");
  });

  it("stays out of the way when scanning cannot start", async () => {
    const { terminal, session, questions, texts } = await setup({ answer: true });
    session.startScan = () => Promise.reject(new Error("Bluetooth is off"));
    await terminal.startup();
    expect(texts("error")).toEqual(["Could not start scanning: Bluetooth is off"]);
    expect(questions).toHaveLength(0);
  });
});
