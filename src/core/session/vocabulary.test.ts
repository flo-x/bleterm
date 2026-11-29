import { describe, expect, it } from "vitest";
import { CommandListTimeout, CommandVocabulary, learnAllCommandLists } from "./vocabulary";

const CATALOG: Record<string, string[]> = {
  wifi: ["scan", "join"],
  sys: ["info", "reboot"],
  log: ["dump"],
};
const SERVICES = Object.keys(CATALOG);

/** Simulates the firmware: it sends a command list only when the selected service changes. */
class FakeDevice {
  selected: number;
  selections: string[] = [];

  constructor(
    private readonly vocab: CommandVocabulary,
    initial: number,
    private readonly silent: string[] = [],
  ) {
    this.selected = initial;
  }

  /** The STATUS reply, optionally with the command list before the service list. */
  sendStatus(commandsFirst = false) {
    const svc = { controlId: "CMDSVC", index: this.selected, items: SERVICES };
    const cmd = { controlId: "CMDCMD", index: 0, items: CATALOG[SERVICES[this.selected]] };
    if (commandsFirst) {
      this.vocab.applyCommandSelector(cmd);
      this.vocab.applyServiceSelector(svc);
    } else {
      this.vocab.applyServiceSelector(svc);
      this.vocab.applyCommandSelector(cmd);
    }
  }

  select = async (service: string) => {
    this.selections.push(service);
    const index = SERVICES.indexOf(service);
    const changed = index !== this.selected;
    this.selected = index;
    if (changed && !this.silent.includes(service)) {
      setTimeout(() => this.vocab.applyCommandSelector({ controlId: "CMDCMD", index: 0, items: CATALOG[service] }), 1);
    }
  };
}

describe("CommandVocabulary", () => {
  it("assigns a command list that arrives before the service list", () => {
    const vocab = new CommandVocabulary();
    new FakeDevice(vocab, 1).sendStatus(true);
    expect(vocab.selectedService).toBe("sys");
    expect(vocab.lists.get("sys")).toEqual(CATALOG.sys);
  });

  it("discards cached lists when the service list changes", () => {
    const vocab = new CommandVocabulary();
    new FakeDevice(vocab, 0).sendStatus();
    expect(vocab.applyServiceSelector({ controlId: "CMDSVC", index: 0, items: SERVICES })).toBe(false);
    expect(vocab.lists.size).toBe(1);
    expect(vocab.applyServiceSelector({ controlId: "CMDSVC", index: 0, items: ["other"] })).toBe(true);
    expect(vocab.lists.size).toBe(0);
  });

  it("resolves a wait only with the list of the awaited service", async () => {
    const vocab = new CommandVocabulary();
    new FakeDevice(vocab, 0).sendStatus();
    const waiting = vocab.waitForCommands("sys", 50);
    vocab.applyCommandSelector({ controlId: "CMDCMD", index: 0, items: ["stale"] });
    vocab.markSelected("sys");
    vocab.applyCommandSelector({ controlId: "CMDCMD", index: 0, items: CATALOG.sys });
    await expect(waiting).resolves.toEqual(CATALOG.sys);
    expect(vocab.lists.get("wifi")).toEqual(["stale"]);
  });
});

describe("learnAllCommandLists", () => {
  it("learns every list from a device that only replies to a changed selection", async () => {
    const vocab = new CommandVocabulary();
    const device = new FakeDevice(vocab, 0);
    device.sendStatus();

    const result = await learnAllCommandLists(vocab, device.select, 50);

    expect(result).toEqual({ learned: ["sys", "log"], failed: [] });
    expect(Object.fromEntries(vocab.lists)).toEqual(CATALOG);
    expect(device.selections).toEqual(["sys", "log", "wifi"]);
    expect(device.selected).toBe(0);
    expect(vocab.selectedService).toBe("wifi");
  });

  it("learns the current service last when STATUS gave no usable list", async () => {
    const vocab = new CommandVocabulary();
    const device = new FakeDevice(vocab, 1);
    vocab.applyServiceSelector({ controlId: "CMDSVC", index: 1, items: SERVICES });

    const result = await learnAllCommandLists(vocab, device.select, 50);

    expect(result).toEqual({ learned: ["log", "wifi", "sys"], failed: [] });
    expect(device.selected).toBe(1);
  });

  it("skips a silent service, keeps going and restores the original selection", async () => {
    const vocab = new CommandVocabulary();
    const device = new FakeDevice(vocab, 0, ["sys"]);
    device.sendStatus();
    const reported: Array<[string, unknown]> = [];

    const result = await learnAllCommandLists(vocab, device.select, 30, (s, r) => reported.push([s, r]));

    expect(result).toEqual({ learned: ["log"], failed: ["sys"] });
    expect(reported[0][1]).toBeInstanceOf(CommandListTimeout);
    expect(device.selected).toBe(0);
    expect(vocab.lists.has("sys")).toBe(false);
  });

  it("does nothing when every list is cached and the original is selected", async () => {
    const vocab = new CommandVocabulary();
    const device = new FakeDevice(vocab, 0);
    device.sendStatus();
    await learnAllCommandLists(vocab, device.select, 50);
    device.selections = [];

    const result = await learnAllCommandLists(vocab, device.select, 50);

    expect(result).toEqual({ learned: [], failed: [] });
    expect(device.selections).toEqual([]);
  });
});
