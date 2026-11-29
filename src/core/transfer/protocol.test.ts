import { describe, expect, it } from "vitest";
import {
  defaultTarget,
  base64Problem,
  encodeAbort,
  encodeBlock,
  encodeCompression,
  encodeStart,
  parseCompression,
  fromBase64,
  isBase64Char,
  parseBlockRequest,
  parseStatus,
  rawBytesForBase64,
  hideBlockData,
  toBase64,
  validateTarget,
  validateUploadTarget,
  OTA_TARGET,
} from "./protocol";

const text = (s: string) => new TextEncoder().encode(s);

describe("base64", () => {
  it("matches the RFC 4648 test vectors", () => {
    for (const [plain, encoded] of [
      ["", ""],
      ["f", "Zg=="],
      ["fo", "Zm8="],
      ["foo", "Zm9v"],
      ["foob", "Zm9vYg=="],
      ["fooba", "Zm9vYmE="],
      ["foobar", "Zm9vYmFy"],
    ]) {
      expect(toBase64(text(plain)), plain).toBe(encoded);
      expect(fromBase64(encoded), encoded).toEqual(text(plain));
    }
  });

  it("round-trips every byte value", () => {
    const all = Uint8Array.from({ length: 256 }, (_, i) => i);
    expect(fromBase64(toBase64(all))).toEqual(all);
  });

  it("refuses text that is not base64", () => {
    expect(fromBase64("abc")).toBeNull();
    expect(fromBase64("ab!d")).toBeNull();
    expect(fromBase64("=abc")).toBeNull();
  });
});

describe("block sizing", () => {
  it("fits the base64 text into the device's maximum", () => {
    expect(rawBytesForBase64(4)).toBe(3);
    expect(rawBytesForBase64(7)).toBe(3);
    expect(rawBytesForBase64(8)).toBe(6);
    expect(rawBytesForBase64(3)).toBe(0);
    for (const max of [4, 7, 100, 341, 344]) {
      const data = new Uint8Array(rawBytesForBase64(max)).fill(255);
      expect(toBase64(data).length).toBeLessThanOrEqual(max);
    }
  });
});

describe("encoding", () => {
  it("builds the start payload with a 0x-prefixed lowercase CRC", () => {
    expect(encodeStart("/a/b.txt", "1700000000000", { kind: "none" }, 1234, 0xabc)).toBe(
      "/a/b.txt;1700000000000;U;1234;0x00000abc",
    );
  });

  it("puts the compression right after the token: U, or T<window>-<uncompressed size>", () => {
    const tamp = { kind: "tamp", window: 10, uncompressedSize: 5000 } as const;
    expect(encodeStart(":OTA", "7", tamp, 1200, 1)).toBe(":OTA;7;T10-5000;1200;0x00000001");
    expect(encodeCompression({ kind: "none" })).toBe("U");
    expect(encodeCompression(tamp)).toBe("T10-5000");
  });

  it("reads a compression field back, and refuses anything else", () => {
    expect(parseCompression("U")).toEqual({ kind: "none" });
    expect(parseCompression("T12-65536")).toEqual({ kind: "tamp", window: 12, uncompressedSize: 65536 });
    for (const bad of ["", "u", "T", "T10", "T10-", "T-5", "T7-5", "T16-5", "T10-x", "T10-5-6", "X10-5", " T10-5"]) {
      expect(parseCompression(bad), bad).toBeNull();
    }
  });

  it("builds the block and abort payloads", () => {
    expect(encodeBlock("t", 6, text("foobar"))).toBe("t;6;Zm9vYmFy");
    expect(encodeAbort("t")).toBe("t");
  });
});

describe("parseStatus", () => {
  it("reads all five fields", () => {
    expect(parseStatus("ACTIVE;123;/f.bin;4096;receiving")).toEqual({
      status: "ACTIVE",
      token: "123",
      filename: "/f.bin",
      sizeReceived: 4096,
      message: "receiving",
    });
  });

  it("keeps semicolons in the message", () => {
    expect(parseStatus("ERROR;1;/f;10;bad crc; expected 0x1;got 0x2")?.message).toBe("bad crc; expected 0x1;got 0x2");
  });

  it("is lenient about missing fields and refuses unknown statuses", () => {
    expect(parseStatus("IDLE")).toEqual({ status: "IDLE", token: "", filename: "", sizeReceived: null, message: "" });
    expect(parseStatus("OK;5;/f")).toMatchObject({ status: "OK", token: "5", sizeReceived: null });
    expect(parseStatus("ACTIVE;1;/f;abc;m")?.sizeReceived).toBeNull();
    expect(parseStatus("BUSY;1;/f;1;m")).toBeNull();
    expect(parseStatus("")).toBeNull();
  });
});

describe("parseBlockRequest", () => {
  it("reads token, offset and maximum", () => {
    expect(parseBlockRequest("123;4096;340")).toEqual({ token: "123", offset: 4096, max: 340 });
  });

  it("refuses anything else", () => {
    for (const bad of ["", "123", "123;4", "123;x;340", "123;4;-1", ";4;340", "123;4.5;340"]) {
      expect(parseBlockRequest(bad), bad).toBeNull();
    }
  });
});

describe("target names", () => {
  it("accepts a name starting with a slash", () => {
    expect(validateTarget("/data/file.bin")).toBeNull();
    expect(validateTarget("/with space.txt")).toBeNull();
    expect(validateTarget("/é.txt")).toBeNull();
  });

  it("explains what is wrong", () => {
    expect(validateTarget("file")).toMatch(/start with \//);
    expect(validateTarget("/")).toMatch(/needs a file name/);
    expect(validateTarget("/a;b")).toMatch(/;/);
    expect(validateTarget("/a\tb")).toMatch(/tabs/);
    expect(validateTarget("/a\nb")).toMatch(/line breaks/);
    expect(validateTarget(`/${"x".repeat(255)}`)).toMatch(/255 bytes/);
    expect(validateTarget(`/${"x".repeat(254)}`)).toBeNull();
    expect(validateTarget(`/${"é".repeat(128)}`)).toMatch(/255 bytes/); // counted in bytes, not characters
  });

  it("derives a valid default from the file name", () => {
    expect(defaultTarget("report.txt")).toBe("/report.txt");
    expect(defaultTarget("a;b\tc.txt")).toBe("/a_b_c.txt");
    expect(validateTarget(defaultTarget("a;b.txt"))).toBeNull();
  });
});

describe("hideBlockData", () => {
  it("replaces the data of a block, keeping token and offset", () => {
    expect(hideBlockData(`\tdev\tTEXT\tCMDSFB\t123;4096;${"A".repeat(300)}`)).toBe("\tdev\tTEXT\tCMDSFB\t123;4096;<data>");
    expect(hideBlockData("\tdev\tTEXT\tCMDSFB\t123;0;QUJD")).toBe("\tdev\tTEXT\tCMDSFB\t123;0;<data>"); // short data too
    expect(hideBlockData("\tdev\tTEXT\tCMDSFB\t123;0;")).toBe("\tdev\tTEXT\tCMDSFB\t123;0;<data>");
  });

  it("leaves every other line alone", () => {
    for (const line of [
      "\tdev\tTEXT\tCMDSFS\t/a;123;U;10;0x00000000",
      "\tdev\tTEXT\tCMDSFQ\t",
      "\tdev\tTEXT\tCMDSFQ\tACTIVE;123;/a;5;",
      "\tdev\tTEXT\tCMDSFA\t123",
      "\tdev\tTEXT\tCMDARG\t" + "x".repeat(300),
      "\tdev\tTEXT\tCMDSFB\t123;4096", // not a block
    ]) {
      expect(hideBlockData(line)).toBe(line);
    }
  });
});

describe("base64Problem", () => {
  it("accepts standard base-64 with padding, which fromBase64 also decodes", () => {
    for (const ok of ["", "Zg==", "Zm8=", "Zm9v", "Zm9vYg==", "AAAA", "+/+/", "QUJDRA=="].filter((t) => t !== "")) {
      expect(base64Problem(ok), ok).toBeNull();
      expect(fromBase64(ok), ok).not.toBeNull();
    }
  });

  it("says when there is nothing", () => {
    expect(base64Problem("")).toBe("there is nothing in it");
  });

  it("names the first character that is not allowed", () => {
    expect(base64Problem("AB-D")).toBe("the character “-” is not a base-64 character");
    expect(base64Problem("AB_D")).toBe("the character “_” is not a base-64 character"); // URL-safe base-64 is another alphabet
    expect(base64Problem('AB"D')).toBe("the character “\"” is not a base-64 character");
    expect(base64Problem("ABé=")).toBe("the character “é” is not a base-64 character");
    expect(base64Problem("AB D")).toMatch(/“ ”/); // a space left in
  });

  it("refuses padding anywhere but the end, and more than two", () => {
    for (const bad of ["Z=g=", "=AAA", "Zg=A", "A===", "AA==AA=="]) {
      expect(base64Problem(bad), bad).toMatch(/padding/);
    }
  });

  it("refuses a length that is not a multiple of 4, padded or not", () => {
    expect(base64Problem("Zm9")).toBe("its length (3 characters) is not a multiple of 4");
    expect(base64Problem("Zm9vY")).toMatch(/length \(5/);
    expect(base64Problem("Zg=")).toMatch(/length \(3/);
  });

  it("agrees with fromBase64 on what is valid", () => {
    for (const t of ["Zg==", "Zm9", "Z=g=", "AB-D", "AAAA", "A===", "Zm8="]) {
      expect(base64Problem(t) === null, t).toBe(fromBase64(t) !== null);
    }
  });
});

describe("isBase64Char", () => {
  it("is the alphabet and the padding, one character at a time", () => {
    for (const c of ["A", "z", "0", "9", "+", "/", "="]) expect(isBase64Char(c), c).toBe(true);
    for (const c of ["-", "_", " ", "\n", '"', "é", "", "AB"]) expect(isBase64Char(c), c).toBe(false);
  });
});


describe("the firmware target", () => {
  it("is :OTA, which is not a file name but is accepted for uploading", () => {
    expect(OTA_TARGET).toBe(":OTA");
    expect(validateTarget(OTA_TARGET)).toMatch(/start with \//);
    expect(validateUploadTarget(OTA_TARGET)).toBeNull();
  });

  it("is exactly :OTA, nothing similar", () => {
    for (const bad of [":ota", ":OTA ", ":OTA2", "OTA", ":"]) expect(validateUploadTarget(bad), bad).not.toBeNull();
    expect(validateUploadTarget("/data.bin")).toBeNull();
  });
});
