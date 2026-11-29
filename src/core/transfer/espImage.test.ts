import { describe, expect, it } from "vitest";
import { checkEspImage, describeEspImage } from "./espImage";

function put32(b: Uint8Array, at: number, v: number) {
  b[at] = v & 255;
  b[at + 1] = (v >>> 8) & 255;
  b[at + 2] = (v >>> 16) & 255;
  b[at + 3] = (v >>> 24) & 255;
}

function ascii(b: Uint8Array, at: number, s: string) {
  for (let i = 0; i < s.length; i++) b[at + i] = s.charCodeAt(i);
}

/** The first segment's data: an application descriptor, then filler. */
function appSegment(size = 300, fields: { project?: string; version?: string } = {}): Uint8Array {
  const d = new Uint8Array(size).map((_, i) => (i * 7) & 255);
  d.fill(0, 0, 256);
  put32(d, 0, 0xabcd5432);
  ascii(d, 16, fields.version ?? "1.2.0");
  ascii(d, 48, fields.project ?? "myproject");
  ascii(d, 80, "11:02:45");
  ascii(d, 96, "Nov 28 2026");
  ascii(d, 112, "v5.2.1");
  return d;
}

interface Build {
  chipId?: number;
  segments?: Uint8Array[];
  hash?: boolean;
  trailing?: number;
}

/** A well-formed image, built the way esp-idf lays it out. */
async function image({ chipId = 0x0009, segments = [appSegment(), new Uint8Array(100).fill(5)], hash = true, trailing = 0 }: Build = {}) {
  const parts: number[] = [];
  const header = new Uint8Array(24);
  header[0] = 0xe9;
  header[1] = segments.length;
  header[12] = chipId & 255;
  header[13] = chipId >> 8;
  header[23] = hash ? 1 : 0;
  parts.push(...header);
  let checksum = 0xef;
  segments.forEach((s, i) => {
    const h = new Uint8Array(8);
    put32(h, 0, 0x3f400000 + i * 0x10000);
    put32(h, 4, s.length);
    parts.push(...h, ...s);
    for (const v of s) checksum ^= v;
  });
  while (parts.length % 16 !== 15) parts.push(0);
  parts.push(checksum);
  let out = Uint8Array.from(parts);
  if (hash) {
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", out));
    out = Uint8Array.from([...out, ...digest]);
  }
  if (trailing) out = Uint8Array.from([...out, ...new Uint8Array(trailing).fill(0xaa)]);
  return out;
}

async function problemOf(bytes: Uint8Array): Promise<string> {
  const r = await checkEspImage(bytes);
  if (r.ok) throw new Error("expected a problem");
  return r.problem;
}

describe("checkEspImage", () => {
  it("accepts a good image and reads its descriptor", async () => {
    const r = await checkEspImage(await image());
    expect(r).toMatchObject({
      ok: true,
      info: {
        chip: "ESP32-S3",
        segments: 2,
        projectName: "myproject",
        version: "1.2.0",
        built: "Nov 28 2026 11:02:45",
        idfVersion: "v5.2.1",
        hashVerified: true,
        trailing: 0,
      },
    });
  });

  it("accepts an image without a SHA-256", async () => {
    const r = await checkEspImage(await image({ hash: false }));
    expect(r).toMatchObject({ ok: true, info: { hashVerified: null } });
  });

  it("accepts data after the image, such as a signature block, and counts it", async () => {
    expect(await checkEspImage(await image({ trailing: 4096 }))).toMatchObject({ ok: true, info: { trailing: 4096 } });
  });

  it("names the chips, and shows the id of an unknown one", async () => {
    for (const [id, name] of [[0, "ESP32"], [2, "ESP32-S2"], [5, "ESP32-C3"], [9, "ESP32-S3"], [0x0d, "ESP32-C6"]] as const) {
      expect(await checkEspImage(await image({ chipId: id }))).toMatchObject({ ok: true, info: { chip: name } });
    }
    expect(await checkEspImage(await image({ chipId: 0x00ee }))).toMatchObject({ ok: true, info: { chip: "chip 0x00ee" } });
  });

  it("accepts the largest number of segments and refuses 0 and 17", async () => {
    const many = Array.from({ length: 16 }, (_, i) => (i === 0 ? appSegment() : new Uint8Array(20).fill(i)));
    expect((await checkEspImage(await image({ segments: many }))).ok).toBe(true);
    const zero = await image();
    zero[1] = 0;
    expect(await problemOf(zero)).toMatch(/not valid/);
    const seventeen = await image();
    seventeen[1] = 17;
    expect(await problemOf(seventeen)).toMatch(/not valid/);
  });

  it("refuses files that are not images", async () => {
    expect(await problemOf(new Uint8Array(0))).toMatch(/too small/);
    expect(await problemOf(new Uint8Array(10).fill(0xe9))).toMatch(/too small/);
    expect(await problemOf(new TextEncoder().encode("this is just a text file, not firmware at all"))).toMatch(/0xE9/);
    expect(await problemOf(new Uint8Array(4096).fill(0xff))).toMatch(/raw flash dump/);
  });

  it("refuses a truncated file at every length, never throwing", async () => {
    const whole = await image();
    for (let n = 0; n < whole.length; n++) {
      const r = await checkEspImage(whole.subarray(0, n));
      expect(r.ok, `length ${n}`).toBe(false);
    }
  });

  it("refuses a damaged byte anywhere in the data, by checksum or by SHA-256", async () => {
    const good = await image();
    for (const at of [60, 200, 330, 400]) {
      const damaged = good.slice();
      damaged[at] ^= 0x01;
      expect((await checkEspImage(damaged)).ok, `byte ${at}`).toBe(false);
    }
    const noHash = await image({ hash: false });
    const damaged = noHash.slice();
    damaged[300] ^= 0x10;
    expect(await problemOf(damaged)).toMatch(/checksum/);
  });

  it("refuses a wrong SHA-256 when the checksum is right", async () => {
    const good = await image();
    const damaged = good.slice();
    damaged[good.length - 1] ^= 0xff;
    expect(await problemOf(damaged)).toMatch(/SHA-256/);
  });

  it("refuses a segment that claims more data than the file has", async () => {
    const bytes = await image();
    put32(bytes, 24 + 4, 0x7fffffff);
    expect(await problemOf(bytes)).toMatch(/truncated/);
  });

  it("refuses an image without an application descriptor, such as a bootloader", async () => {
    const boot = appSegment();
    put32(boot, 0, 0);
    expect(await problemOf(await image({ segments: [boot] }))).toMatch(/no application descriptor/);
    expect(await problemOf(await image({ segments: [new Uint8Array(100).fill(1)] }))).toMatch(/no application descriptor/);
  });

  it("does not choke on a descriptor with text that is not text", async () => {
    const seg = appSegment();
    seg.fill(0xc3, 48, 80); // a project name of 32 non-ASCII bytes, no terminator
    const r = await checkEspImage(await image({ segments: [seg] }));
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.info.projectName).toBe("?".repeat(32));
  });
});

describe("describeEspImage", () => {
  it("is one line with what the user wants to see", async () => {
    const r = await checkEspImage(await image());
    if (!r.ok) throw new Error("not ok");
    expect(describeEspImage(r.info)).toBe(
      "ESP32-S3 · myproject 1.2.0 · built Nov 28 2026 11:02:45 · checksum and SHA-256 OK",
    );
    const plain = await checkEspImage(await image({ hash: false }));
    if (!plain.ok) throw new Error("not ok");
    expect(describeEspImage(plain.info)).toMatch(/checksum OK$/);
  });
});
