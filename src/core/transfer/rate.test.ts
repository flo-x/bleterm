import { describe, expect, it } from "vitest";
import { MIN_RATE_FOR_ETA, RATE_TIME_CONSTANT_S, addToRate, rateAt, remainingMs, startRate } from "./rate";

/** Feeds `seconds` seconds of a steady `rate` B/s, reporting every `step` seconds, from time `from` (ms). */
function feed(state: ReturnType<typeof startRate>, from: number, seconds: number, rate: number, step = 0.1) {
  let s = state;
  let t = from;
  for (let i = 0; i < Math.round(seconds / step); i++) {
    t += step * 1000;
    s = addToRate(s, t, rate * step);
  }
  return { state: s, end: t };
}

describe("rate average", () => {
  it("says nothing before the first report", () => {
    expect(rateAt(null, 0)).toBeNull();
    expect(rateAt(startRate(0), 5000)).toBeNull();
  });

  it("is exactly the rate of a single interval, however short", () => {
    for (const ms of [4, 100, 1000, 20_000]) {
      const s = addToRate(startRate(0), ms, (255 * ms) / 1000);
      expect(rateAt(s, ms)).toBeCloseTo(255, 6);
    }
  });

  it("stays at a steady rate whatever the spacing of the reports", () => {
    let s = startRate(0);
    let t = 0;
    for (const gap of [3, 250, 40, 900, 7, 1500, 120, 2200, 60]) {
      t += gap;
      s = addToRate(s, t, (100 * gap) / 1000);
    }
    expect(rateAt(s, t)).toBeCloseTo(100, 6);
  });

  it("follows a change with a time constant of 3 s: after 3 s it has covered 1 - 1/e of the way", () => {
    expect(RATE_TIME_CONSTANT_S).toBe(3);
    const steady = feed(startRate(0), 0, 60, 100);
    const stepped = feed(steady.state, steady.end, 3, 200);
    const expected = 100 + 100 * (1 - Math.exp(-1));
    expect(Math.abs(rateAt(stepped.state, stepped.end)! - expected)).toBeLessThan(1);
  });

  it("ignores a report at the same time as the previous one or earlier, and keeps the state", () => {
    const s = addToRate(startRate(1000), 2000, 100);
    expect(addToRate(s, 2000, 50)).toBe(s);
    expect(addToRate(s, 1500, 50)).toBe(s);
  });

  it("falls by itself when nothing comes in, towards zero", () => {
    const s = addToRate(startRate(0), 1000, 255);
    const at = (ms: number) => rateAt(s, ms)!;
    expect(at(1000)).toBeCloseTo(255, 6);
    expect(at(2000)).toBeLessThan(at(1000));
    expect(at(4000)).toBeLessThan(at(2000));
    expect(at(1000 + 60_000)).toBeLessThan(1);
  });
});

describe("time remaining", () => {
  it("is the bytes left over the rate", () => {
    expect(remainingMs(1000, 100)).toBe(10_000);
    expect(remainingMs(0, 100)).toBe(0);
  });

  it("is unknown without a rate, or with one too low to mean anything", () => {
    expect(remainingMs(1000, null)).toBeNull();
    expect(remainingMs(1000, MIN_RATE_FOR_ETA - 0.01)).toBeNull();
    expect(remainingMs(1000, MIN_RATE_FOR_ETA)).not.toBeNull();
  });
});
