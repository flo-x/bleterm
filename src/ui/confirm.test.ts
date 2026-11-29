import { describe, expect, it } from "vitest";
import { answerHint, parseAnswer } from "./confirm";

describe("parseAnswer", () => {
  it("takes the default on an empty line", () => {
    expect(parseAnswer("", true)).toBe(true);
    expect(parseAnswer("   ", true)).toBe(true);
    expect(parseAnswer("", false)).toBe(false);
  });

  it("understands y and yes in any case, whatever the default", () => {
    for (const yes of ["y", "Y", "yes", "YES", " Yes "]) {
      expect(parseAnswer(yes, false), yes).toBe(true);
      expect(parseAnswer(yes, true), yes).toBe(true);
    }
  });

  it("treats n, no and anything else as no, even when yes is the default", () => {
    for (const no of ["n", "N", "no", "NO", "/scan", "yep", "yy", "connect"]) {
      expect(parseAnswer(no, true), no).toBe(false);
      expect(parseAnswer(no, false), no).toBe(false);
    }
  });
});

describe("answerHint", () => {
  it("capitalises the default", () => {
    expect(answerHint(true)).toBe("(Y/n)");
    expect(answerHint(false)).toBe("(y/N)");
  });
});
