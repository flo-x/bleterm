import { describe, expect, it } from "vitest";
import { buildCustomMessage, tokenize } from "./send";

describe("tokenize", () => {
  it("splits on spaces and keeps quoted fields together", () => {
    expect(tokenize('TEXT CMDLN "sys echo  hi"')).toEqual(["TEXT", "CMDLN", "sys echo  hi"]);
    expect(tokenize('a "b \\"c\\" \\\\" ""')).toEqual(["a", 'b "c" \\', ""]);
  });

  it("rejects malformed quoting", () => {
    expect(() => tokenize('a "b')).toThrow("Unterminated quote");
    expect(() => tokenize('a "b"c')).toThrow("followed by a space");
    expect(() => tokenize('a b"c')).toThrow("inside double quotes");
  });
});

describe("buildCustomMessage", () => {
  it("builds messages with tabs and the Device_ID", () => {
    expect(buildCustomMessage("BTTN CMDRUN", "D1")).toBe("\tD1\tBTTN\tCMDRUN\n");
    expect(buildCustomMessage('text CMDLN "sys echo hello world"', "D1")).toBe("\tD1\tTEXT\tCMDLN\tsys echo hello world\n");
    expect(buildCustomMessage("SLCTR CMDSVC 2", "D1")).toBe("\tD1\tSLCTR\tCMDSVC\t2\n");
    expect(buildCustomMessage("STATUS", "D1")).toBe("\tD1\tSTATUS\n");
    expect(buildCustomMessage("WHO", null)).toBe("\tWHO\n");
  });

  it("sends whatever fields the user gives, however many", () => {
    expect(buildCustomMessage("TEXT", "D1")).toBe("\tD1\tTEXT\n"); // no control ID
    expect(buildCustomMessage("TEXT CMDLN", "D1")).toBe("\tD1\tTEXT\tCMDLN\n"); // no data
    expect(buildCustomMessage("TEXT CMDLN a b c", "D1")).toBe("\tD1\tTEXT\tCMDLN\ta\tb\tc\n"); // too much data
    expect(buildCustomMessage("STATUS x", "D1")).toBe("\tD1\tSTATUS\tx\n"); // a type that takes none
    expect(buildCustomMessage("BTTN CMDRUN 1 2", "D1")).toBe("\tD1\tBTTN\tCMDRUN\t1\t2\n");
    expect(buildCustomMessage("WHO extra", null)).toBe("\tWHO\textra\n");
    expect(buildCustomMessage('SLCTR CMDSVC 1 a b c d e f', "D1")).toBe("\tD1\tSLCTR\tCMDSVC\t1\ta\tb\tc\td\te\tf\n");
  });

  it("sends no argument at all when none is given, and an empty one when it is written as quotes", () => {
    expect(buildCustomMessage("TEXT CMDSFQ", "D1")).toBe("\tD1\tTEXT\tCMDSFQ\n"); // the file-transfer status query
    expect(buildCustomMessage('TEXT CMDSFQ ""', "D1")).toBe("\tD1\tTEXT\tCMDSFQ\t\n");
    expect(buildCustomMessage('TEXT "" x', "D1")).toBe("\tD1\tTEXT\t\tx\n"); // even an empty control ID
  });

  it("still refuses an unknown type or no type at all", () => {
    expect(() => buildCustomMessage("FOO X", "D1")).toThrow('Unknown message type "FOO"');
    expect(() => buildCustomMessage("", "D1")).toThrow("Usage");
  });

  it("rejects tabs inside fields, oversize messages and missing Device_ID", () => {
    expect(() => buildCustomMessage('TEXT X "a\tb"', "D1")).toThrow("tabs or line breaks");
    expect(() => buildCustomMessage(`TEXT X "${"a".repeat(1100)}"`, "D1")).toThrow("longer than");
    expect(() => buildCustomMessage("BTTN X", null)).toThrow("No Device_ID");
  });
});
