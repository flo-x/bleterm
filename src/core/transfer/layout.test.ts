import { describe, expect, it } from "vitest";
import { fromBase64, toBase64, validateTarget } from "./protocol";
import {
  LAYOUT_VERSION_MAX,
  layoutCommand,
  layoutFile,
  layoutFileName,
  layoutTarget,
  layoutVersionFromTarget,
  nextReminder,
  normalizeLayoutVersion,
  prepareLayout,
  sanitizeLayoutVersion,
  validateLayoutVersion,
} from "./layout";

describe("validateLayoutVersion", () => {
  it("accepts one to five digits, which is any non-negative integer up to 99999", () => {
    for (const ok of ["0", "1", "12", "007", "99999", "00000", "12345"]) {
      expect(validateLayoutVersion(ok), ok).toBeNull();
    }
  });

  it("asks for a version when there is none", () => {
    expect(validateLayoutVersion("")).toBe("Enter the layout version.");
  });

  it("refuses six digits", () => {
    expect(LAYOUT_VERSION_MAX).toBe(5);
    expect(validateLayoutVersion("123456")).toMatch(/at most 5/);
  });

  it("refuses anything but digits: letters, signs, dots, spaces, separators, other scripts' digits", () => {
    for (const bad of ["a", "1a", "v2", "-1", "+1", "1.2", "1,5", "1 2", " 1", "1\t", "1_0", "1e3", "０１", "١٢", "²", "1/2", "../1", "1;2"]) {
      expect(validateLayoutVersion(bad), bad).toBe("The version must be a non-negative integer: digits only.");
    }
  });
});

describe("sanitizeLayoutVersion", () => {
  it("keeps only the digits and cuts to five", () => {
    expect(sanitizeLayoutVersion("v 1-2!")).toBe("12");
    expect(sanitizeLayoutVersion("1.2.3")).toBe("123");
    expect(sanitizeLayoutVersion("-5")).toBe("5");
    expect(sanitizeLayoutVersion("1234567")).toBe("12345");
    expect(sanitizeLayoutVersion("abc")).toBe("");
    expect(sanitizeLayoutVersion("")).toBe("");
    expect(sanitizeLayoutVersion("007")).toBe("007"); // typed as it is, leading zeros included
  });

  it("drops digits of other scripts, which are not 0 to 9", () => {
    expect(sanitizeLayoutVersion("١٢３４")).toBe("");
    expect(sanitizeLayoutVersion("1٢3")).toBe("13");
  });

  it("always gives something that validates, unless it is empty", () => {
    for (const messy of ["  x  ", "~~v1.0~~", "日本語1", "9".repeat(40), "1e3", "-0"]) {
      const clean = sanitizeLayoutVersion(messy);
      expect(clean === "" || validateLayoutVersion(clean) === null, messy).toBe(true);
    }
  });
});

describe("normalizeLayoutVersion", () => {
  it("turns the version into a number: no leading zeros", () => {
    expect(normalizeLayoutVersion("007")).toBe("7");
    expect(normalizeLayoutVersion("0012")).toBe("12");
    expect(normalizeLayoutVersion("00000")).toBe("0");
    expect(normalizeLayoutVersion("0")).toBe("0");
    expect(normalizeLayoutVersion("10")).toBe("10"); // zeros that are not leading stay
    expect(normalizeLayoutVersion("99999")).toBe("99999");
  });

  it("is idempotent, and leaves what is not a number alone", () => {
    for (const v of ["7", "12", "0", "99999"]) expect(normalizeLayoutVersion(normalizeLayoutVersion(v))).toBe(v);
    expect(normalizeLayoutVersion("")).toBe("");
    expect(normalizeLayoutVersion("1a")).toBe("1a");
  });

  it("gives, for every version the field accepts, a number from 0 to 99999 that reads back the same", () => {
    for (const v of ["0", "00", "000", "007", "0100", "12345", "00001", "99999"]) {
      const n = normalizeLayoutVersion(v);
      expect(n).toBe(String(Number(v)));
      expect(Number(n)).toBeGreaterThanOrEqual(0);
      expect(Number(n)).toBeLessThanOrEqual(99999);
    }
  });
});

describe("the layout file", () => {
  it("is named /DashLayout_<version>.txt, which is a valid target name", () => {
    expect(layoutFileName("12")).toBe("DashLayout_12.txt");
    expect(layoutTarget("12")).toBe("/DashLayout_12.txt");
    expect(validateTarget(layoutTarget("99999"))).toBeNull();
  });

  it("writes the version as a number, without leading zeros, in the name and the target", () => {
    expect(layoutFileName("007")).toBe("DashLayout_7.txt");
    expect(layoutTarget("007")).toBe("/DashLayout_7.txt");
    expect(layoutTarget("00000")).toBe("/DashLayout_0.txt");
    expect(layoutFile("x", "0100").name).toBe("DashLayout_100.txt");
  });

  it("holds the text it is given, in UTF-8, exactly", () => {
    const file = layoutFile("line 1\nline 2 é€\n", "3");
    expect(file.name).toBe("DashLayout_3.txt");
    expect(new TextDecoder().decode(file.bytes)).toBe("line 1\nline 2 é€\n");
    expect(file.bytes.length).toBe(new TextEncoder().encode("line 1\nline 2 é€\n").length);
    expect(file.bytes.length).toBeGreaterThan("line 1\nline 2 é€\n".length); // multi-byte characters
  });
});

describe("the command to run after the upload", () => {
  it("is `dashio layout <version>`, with the version as a number", () => {
    expect(layoutCommand("12")).toBe("dashio layout 12");
    expect(layoutCommand("0")).toBe("dashio layout 0");
    expect(layoutCommand("007")).toBe("dashio layout 7");
  });

  it("finds the version in the target name", () => {
    for (const version of ["0", "1", "7", "10", "12345"]) {
      expect(layoutVersionFromTarget(layoutTarget(version)), version).toBe(version);
    }
    expect(layoutVersionFromTarget(layoutTarget("007"))).toBe("7"); // the target never has the zeros
  });

  it("returns null for any other name, including the old forms with letters or dots", () => {
    for (const other of [
      "/fw.bin",
      "/DashLayout_.txt",
      "/DashLayout_007.txt", // leading zeros: not made by the app any more
      "/DashLayout_00.txt",
      "/DashLayout_123456.txt",
      "/DashLayout_1.2.txt",
      "/DashLayout_v1.txt",
      "DashLayout_1.txt",
      "/DashLayout_1.txt.bak",
      "/x/DashLayout_1.txt",
    ]) {
      expect(layoutVersionFromTarget(other), other).toBeNull();
    }
  });
});

describe("nextReminder", () => {
  const layoutJob = (state: string, target = "/DashLayout_12.txt") => ({ origin: "layout", state, target });

  it("shows the command when a layout upload succeeds", () => {
    expect(nextReminder(null, layoutJob("ok"))).toBe("dashio layout 12");
  });

  it("clears it when the next layout upload starts, and shows the new command when that one succeeds", () => {
    let reminder = nextReminder(null, layoutJob("ok"));
    reminder = nextReminder(reminder, layoutJob("starting", "/DashLayout_13.txt"));
    expect(reminder).toBeNull();
    reminder = nextReminder(reminder, layoutJob("sending", "/DashLayout_13.txt"));
    expect(reminder).toBeNull();
    reminder = nextReminder(reminder, layoutJob("ok", "/DashLayout_13.txt"));
    expect(reminder).toBe("dashio layout 13");
  });

  it("is not shown for a failed or cancelled layout upload", () => {
    for (const state of ["error", "cancelled"]) {
      expect(nextReminder(null, layoutJob(state))).toBeNull();
    }
  });

  it("keeps it through progress events", () => {
    expect(nextReminder("dashio layout 12", layoutJob("sending"))).toBe("dashio layout 12");
    expect(nextReminder("dashio layout 12", layoutJob("cancelling"))).toBe("dashio layout 12");
  });

  it("is not touched by uploads from the Upload tab, which may come before the command is run", () => {
    const other = (state: string) => ({ origin: null, state, target: "/fw.bin" });
    for (const state of ["starting", "sending", "ok", "error"]) {
      expect(nextReminder("dashio layout 12", other(state)), state).toBe("dashio layout 12");
      expect(nextReminder(null, other(state)), state).toBeNull();
    }
  });

  it("shows nothing for a layout upload whose target is not a layout name", () => {
    expect(nextReminder(null, layoutJob("ok", "/something.txt"))).toBeNull();
  });
});

describe("prepareLayout", () => {
  const value = (input: string) => {
    const result = prepareLayout(input);
    expect(result.ok, input).toBe(true);
    return result.ok ? result.value : "";
  };
  const problem = (input: string) => {
    const result = prepareLayout(input);
    expect(result.ok, input).toBe(false);
    return result.ok ? "" : result.problem;
  };

  it("keeps a single line of base-64 as it is", () => {
    expect(value("QUJDREVG")).toBe("QUJDREVG");
    expect(value("Zm9vYg==")).toBe("Zm9vYg==");
  });

  it("strips spaces and double quotes from both ends of every line, in any mix", () => {
    expect(value('  "QUJD"  ')).toBe("QUJD");
    expect(value('"QUJD')).toBe("QUJD");
    expect(value('QUJD"')).toBe("QUJD");
    expect(value('""QUJD""')).toBe("QUJD");
    expect(value(' " " QUJD " " ')).toBe("QUJD");
    expect(value('\t"QUJD"\t')).toBe("QUJD"); // tabs and carriage returns at the ends go too
  });

  it("joins the lines and removes the spaces, tabs and line breaks that are left", () => {
    expect(value("QUJD\nREVG")).toBe("QUJDREVG");
    expect(value("QU JD\n  RE\tVG  ")).toBe("QUJDREVG"); // inside a line too
    expect(value("QUJD\r\nREVG\r\n")).toBe("QUJDREVG");
    expect(value("QUJD\rREVG")).toBe("QUJDREVG"); // a lone carriage return ends a line as well
    expect(value('"QUJD"\n\n   \n"REVG"\n')).toBe("QUJDREVG"); // blank lines vanish
  });

  it("does the stripping per line before joining: quotes between lines go, quotes inside a line stay and are refused", () => {
    expect(value('"QUJD"\n"REVG"')).toBe("QUJDREVG");
    expect(problem('QU"JD')).toContain("“\"”");
  });

  it("handles the pieces of a long value spread over many lines", () => {
    const encoded = toBase64(Uint8Array.from({ length: 300 }, (_, i) => i & 255));
    const wrapped = encoded.match(/.{1,16}/g)!.map((part) => `  "${part}"  `).join("\n");
    expect(value(wrapped)).toBe(encoded);
  });

  it("refuses text that is not base-64, saying why and, for a character, on which line", () => {
    expect(problem("QUJD\nRE-G")).toBe("line 2 has the character “-”, which is not a base-64 character");
    expect(problem("QUJD\n\n\nRE_G")).toMatch(/^line 4 has the character “_”/); // blank lines count
    expect(problem('AAAA,\nBBBB')).toMatch(/^line 1 has the character “,”/); // a comma left by a JSON-like list
    expect(problem("AAAA é")).toMatch(/^line 1 has the character “é”/);
  });

  it("refuses bad padding and bad lengths, after the characters are fine", () => {
    expect(problem("QUJ")).toMatch(/length \(3 characters\)/);
    expect(problem("QU=D")).toMatch(/padding/);
    expect(problem("QUJD\n=RE=")).toMatch(/padding/);
    expect(problem("QUJDR")).toMatch(/length \(5/);
  });

  it("refuses input with nothing in it", () => {
    for (const empty of ["", "   ", '""', '" "\n"  "', "\n\n", "\t \r\n"]) {
      expect(problem(empty), JSON.stringify(empty)).toBe("there is nothing in it");
    }
  });

  it("never returns a value that has whitespace in it, or is not decodable base-64", () => {
    for (const input of ['"QUJD"\n "REVG"', "Zm9v\r\nYg==", " Zm 9v ", "AAAA\tAAAA"]) {
      const result = value(input);
      expect(result).not.toMatch(/[ \t\r\n"]/);
      expect(fromBase64(result)).not.toBeNull();
    }
  });
});

