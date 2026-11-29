import { describe, expect, it } from "vitest";
import {
  asEventLog,
  asSelector,
  asWho,
  encodeMessage,
  msg,
  parseFirmwareCapabilities,
  parseLine,
  utf8Length,
} from "./codec";

describe("firmware capabilities", () => {
  it("reads fw_ver and hasSetLayout, keeping every key", () => {
    expect(parseFirmwareCapabilities('{"fw_ver": "1.0.0", "hasSetLayout":1, "x": 2}')).toEqual({
      fwVer: "1.0.0",
      hasSetLayout: true,
      fileCompression: null,
      raw: { fw_ver: "1.0.0", hasSetLayout: 1, x: 2 },
    });
    expect(parseFirmwareCapabilities('{"fw_ver": null, "hasSetLayout": 0}')).toMatchObject({
      fwVer: null,
      hasSetLayout: false,
    });
    expect(parseFirmwareCapabilities('{"fileCompression": ["U", "T10", 3]}')?.fileCompression).toEqual(["U", "T10"]);
    expect(parseFirmwareCapabilities('{"fileCompression": "U"}')?.fileCompression).toBeNull();
    expect(parseFirmwareCapabilities("{}")).toMatchObject({ fwVer: null, hasSetLayout: false });
  });

  it("rejects values that are not JSON objects", () => {
    expect(parseFirmwareCapabilities("1.0.0")).toBeNull();
    expect(parseFirmwareCapabilities("[1]")).toBeNull();
    expect(parseFirmwareCapabilities("null")).toBeNull();
  });
});

describe("encode", () => {
  it("builds system and control messages", () => {
    expect(msg.who()).toBe("\tWHO\n");
    expect(msg.connect("ID1")).toBe("\tID1\tCONNECT\n");
    expect(msg.selector("ID1", "CMDSVC", 2)).toBe("\tID1\tSLCTR\tCMDSVC\t2\n");
    expect(msg.button("ID1", "CMDRUN")).toBe("\tID1\tBTTN\tCMDRUN\n");
  });

  it("replaces tabs and line breaks inside fields with spaces", () => {
    expect(msg.text("ID1", "CMDARG", "a\tb\nc\r\nd")).toBe("\tID1\tTEXT\tCMDARG\ta b c  d\n");
    // No argument at all differs from an empty argument, which leaves a tab after the control ID.
    expect(msg.text("ID1", "CMDSFQ")).toBe("\tID1\tTEXT\tCMDSFQ\n");
    expect(msg.text("ID1", "CMDSFQ", "")).toBe("\tID1\tTEXT\tCMDSFQ\t\n");
  });

  it("keeps an empty argument as an empty field", () => {
    expect(encodeMessage("ID1", "TEXT", ["CMDARG", ""])).toBe("\tID1\tTEXT\tCMDARG\t\n");
  });

  it("measures arguments in UTF-8 bytes", () => {
    expect(utf8Length("aé€")).toBe(1 + 2 + 3);
  });
});

describe("decode", () => {
  it("parses messages with and without a device ID", () => {
    expect(parseLine("\tWHO")).toEqual({ deviceId: "", type: "WHO", fields: [] });
    expect(parseLine("\tFE:ED\tBTTN\tOnOff\tON")).toEqual({
      deviceId: "FE:ED",
      type: "BTTN",
      fields: ["OnOff", "ON"],
    });
    expect(parseLine("")).toBeNull();
  });

  it("reads a WHO reply", () => {
    expect(asWho(parseLine("\tFE:ED\tWHO\tESP32\tBench\t3")!)).toEqual({
      deviceId: "FE:ED",
      deviceType: "ESP32",
      deviceName: "Bench",
      configRev: 3,
    });
  });

  it("reads selector index with and without items", () => {
    expect(asSelector(parseLine("\tD\tSLCTR\tCMDSVC\t1\twifi\tsys")!)).toEqual({
      controlId: "CMDSVC",
      index: 1,
      items: ["wifi", "sys"],
    });
    expect(asSelector(parseLine("\tD\tSLCTR\tCMDCMD\t0")!)?.items).toBeNull();
    expect(asSelector(parseLine("\tD\tSLCTR\tCMDCMD\tnan")!)?.index).toBeNull();
  });

  it("reads short-format event log lines", () => {
    expect(asEventLog(parseLine("\tD\tLOG\tCMDEVT\t\tred\tline 1\tline 2")!)).toEqual({
      controlId: "CMDEVT",
      entries: [{ color: "red", lines: ["line 1", "line 2"] }],
    });
  });

  it("reads a real device reply, dropping the empty field after the trailing tab", () => {
    const line =
      "\t4c:eb:d6:7c:eb:6e\tLOG\tCMDRES\t\twhite\t> system status \tStatus for service system\t    runLevel: 2\t";
    expect(asEventLog(parseLine(line)!)).toEqual({
      controlId: "CMDRES",
      entries: [{ color: "white", lines: ["> system status ", "Status for service system", "    runLevel: 2"] }],
    });
  });

  it("reads long-format event log entries", () => {
    const line = '\tD\tLOG\tCMDEVT\tdash-1\t{"time":"t","color":"#FF0000","lines":["a","b"]}\t{"lines":["c"]}';
    expect(asEventLog(parseLine(line)!)?.entries).toEqual([
      { color: "#FF0000", lines: ["a", "b"] },
      { color: "", lines: ["c"] },
    ]);
  });
});
