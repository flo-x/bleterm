import { describe, expect, it } from "vitest";
import { takeoverQuestion } from "./takeover";

describe("takeoverQuestion", () => {
  it("names the other client and asks for confirmation", () => {
    const text = takeoverQuestion({ peer: "192.168.1.9", since: Date.UTC(2026, 10, 19, 12, 30) }, "en-GB");
    expect(text).toContain("192.168.1.9");
    expect(text).toMatch(/since \d{2}:\d{2}:\d{2}/);
    expect(text).toContain("Take it over?");
  });

  it("leaves the time out when it is not a date", () => {
    expect(takeoverQuestion({ peer: "x", since: Number.NaN })).not.toContain("since");
  });
});
