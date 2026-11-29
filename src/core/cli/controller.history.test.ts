import { describe, expect, it } from "vitest";
import type { KeyValueStorage } from "../persist/storage";
import { Session } from "../session/session";
import { SimulatedTransport } from "../transport/simulated";
import { TerminalController, type TerminalHost, type TerminalLine } from "./controller";
import { HISTORY_KEY, History } from "./history";

function memory(): KeyValueStorage & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => void data.set(k, v),
    removeItem: (k) => void data.delete(k),
  };
}

async function setup(options: { lines?: number; withHistory?: boolean } = {}) {
  const { lines: count = 0, withHistory = true } = options;
  const session = await Session.create(new SimulatedTransport({ replyDelayMs: 1 }));
  const printed: TerminalLine[] = [];
  const storage = memory();
  const history = new History(undefined, storage);
  for (let i = 1; i <= count; i++) history.push(`command ${i}`);
  const host: TerminalHost = {
    print: (l) => printed.push(l),
    clear: () => undefined,
    quit: () => undefined,
    ...(withHistory ? { history } : {}),
  };
  const terminal = new TerminalController(session, host, 30);
  const run = async (line: string) => {
    printed.length = 0;
    await terminal.submit(line);
    return printed.filter((l) => l.kind !== "input");
  };
  return { run, history, storage };
}

const texts = (lines: TerminalLine[]) => lines.map((l) => l.text);

describe("/history list", () => {
  it("shows the last 20 lines with their numbers by default, and says what is not shown", async () => {
    const { run } = await setup({ lines: 25 });
    const out = await run("/history");
    expect(texts(out).slice(0, 2)).toEqual([" 6  command 6", " 7  command 7"]);
    expect(texts(out)).toContain("25  command 25");
    expect(out.filter((l) => l.kind === "info")).toHaveLength(21);
    expect(texts(out)[texts(out).length - 1]).toBe("(5 older lines not shown; /history list all)");
    expect(texts(await run("/history list"))).toEqual(texts(out));
  });

  it("takes a count, or all", async () => {
    const { run } = await setup({ lines: 5 });
    expect(texts(await run("/history list 2"))).toEqual(["4  command 4", "5  command 5", "(3 older lines not shown; /history list all)"]);
    expect(texts(await run("/history list all"))).toHaveLength(5);
    expect(texts(await run("/history list 50"))).toHaveLength(5);
  });

  it("says when the history is empty", async () => {
    const { run } = await setup();
    expect(texts(await run("/history"))).toEqual(["History is empty"]);
  });

  it("rejects a bad count and unknown subcommands with the usage", async () => {
    const { run } = await setup({ lines: 3 });
    for (const line of ["/history list 0", "/history list x", "/history list -1", "/history list 1 2", "/history what", "/history clear now"]) {
      const out = await run(line);
      expect(out).toEqual([{ kind: "error", text: "Usage: /history [list [n|all] | clear]" }]);
    }
  });
});

describe("/history clear", () => {
  it("forgets every line, in memory and in the storage, and says how many", async () => {
    const { run, history, storage } = await setup({ lines: 3 });
    expect(storage.data.has(HISTORY_KEY)).toBe(true);
    expect(texts(await run("/history clear"))).toEqual(["History cleared (3 lines)"]);
    expect(history.all).toEqual([]);
    expect(storage.data.has(HISTORY_KEY)).toBe(false);
    expect(texts(await run("/history"))).toEqual(["History is empty"]);
  });

  it("uses the singular for one line", async () => {
    const { run } = await setup({ lines: 1 });
    expect(texts(await run("/history clear"))).toEqual(["History cleared (1 line)"]);
  });

  it("starts a fresh history afterwards, and Up has nothing to recall", async () => {
    const { run, history, storage } = await setup({ lines: 3 });
    await run("/history clear");
    expect(history.previous("draft")).toBe("draft");
    history.push("after");
    expect(history.all).toEqual(["after"]);
    expect(JSON.parse(storage.data.get(HISTORY_KEY)!)).toEqual(["after"]);
  });
});

it("reports that there is no history when the host has none", async () => {
  const { run } = await setup({ withHistory: false });
  expect(await run("/history")).toEqual([{ kind: "error", text: "There is no input history here" }]);
  expect(await run("/history clear")).toEqual([{ kind: "error", text: "There is no input history here" }]);
});
