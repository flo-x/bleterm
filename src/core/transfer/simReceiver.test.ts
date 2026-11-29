import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SLOW_LINK_DELAY, SimulatedFileReceiver, type ReceiverOptions } from "./simReceiver";

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(0);
});
afterEach(() => vi.useRealTimers());

/** Asks the device for its status `n` times at once and returns how long each answer took to arrive. */
async function delays(options: Partial<ReceiverOptions>, n = 6000): Promise<number[]> {
  const arrived: number[] = [];
  const receiver = new SimulatedFileReceiver(() => arrived.push(Date.now()), options);
  for (let i = 0; i < n; i++) receiver.handle("CMDSFQ", "");
  await vi.advanceTimersByTimeAsync(1000);
  receiver.dispose();
  return arrived;
}

describe("the delay of the simulated device's messages", () => {
  it("is none by default", async () => {
    const waits = await delays({});
    expect(waits).toHaveLength(6000);
    expect(waits.every((w) => w === 0)).toBe(true);
  });

  it("follows the profile: 70% at once, 25% after 10 to 50 ms, 5% after 50 to 200 ms", async () => {
    const waits = await delays({ delay: SLOW_LINK_DELAY, seed: 5 });
    expect(waits).toHaveLength(6000);
    const share = (test: (w: number) => boolean) => waits.filter(test).length / waits.length;
    expect(share((w) => w === 0)).toBeGreaterThan(0.67);
    expect(share((w) => w === 0)).toBeLessThan(0.73);
    expect(share((w) => w >= 10 && w < 50)).toBeGreaterThan(0.22);
    expect(share((w) => w >= 10 && w < 50)).toBeLessThan(0.28);
    expect(share((w) => w >= 50)).toBeGreaterThan(0.03);
    expect(share((w) => w >= 50)).toBeLessThan(0.07);
    expect(Math.min(...waits.filter((w) => w > 0))).toBeGreaterThanOrEqual(10);
    expect(Math.max(...waits)).toBeLessThanOrEqual(200);
  });

  it("is spread over each range, not at its edges", async () => {
    const waits = await delays({ delay: SLOW_LINK_DELAY, seed: 9 }, 20000);
    const mid = waits.filter((w) => w >= 10 && w <= 50);
    expect(mid.filter((w) => w < 20).length).toBeGreaterThan(0);
    expect(mid.filter((w) => w > 40).length).toBeGreaterThan(0);
    const slow = waits.filter((w) => w > 50);
    expect(slow.filter((w) => w < 100).length).toBeGreaterThan(0);
    expect(slow.filter((w) => w > 150).length).toBeGreaterThan(0);
  });

  it("does not change which messages are lost", async () => {
    const lost = async (delay: ReceiverOptions["delay"]) => {
      const receiver = new SimulatedFileReceiver(() => undefined, { dropRate: 0.2, seed: 3, delay });
      for (let i = 0; i < 500; i++) receiver.handle("CMDSFQ", "");
      await vi.advanceTimersByTimeAsync(1000);
      receiver.dispose();
      return receiver.log.map((l) => l.dropped);
    };
    expect(await lost(SLOW_LINK_DELAY)).toEqual(await lost(null));
  });

  it("sends nothing after dispose", async () => {
    const arrived: number[] = [];
    const receiver = new SimulatedFileReceiver(() => arrived.push(Date.now()), { delay: [{ share: 1, minMs: 100, maxMs: 100 }] });
    receiver.handle("CMDSFQ", "");
    receiver.dispose();
    await vi.advanceTimersByTimeAsync(1000);
    expect(arrived).toEqual([]);
  });
});
