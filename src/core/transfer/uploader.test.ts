import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { SendTextOptions, SessionState } from "../session/session";
import { tampCompress } from "./compress";
import { crc32, formatCrc32 } from "./crc32";
import { DEFAULT_UPLOAD_OPTIONS, type UploadOptions } from "./options";
import { fromBase64, toBase64 } from "./protocol";
import { rateAt } from "./rate";
import { SLOW_LINK_DELAY, SimulatedFileReceiver, type ReceiverOptions } from "./simReceiver";
import { FileUploader, type TransferLink, type UploadJob } from "./uploader";

interface Sent {
  controlId: string;
  payload: string;
  /** True when the message was sent with no argument at all (not even an empty one). */
  noArgument: boolean;
  at: number;
  /** The options the uploader passed: how the message can be withdrawn while it waits in the queue. */
  options: SendTextOptions | undefined;
}

class FakeLink implements TransferLink {
  state: SessionState = "ready";
  readonly sent: Sent[] = [];
  failSends = false;
  /** While true, a send is recorded at once but finishes only when `releaseHeld` is called (a stuck write). */
  hold = false;
  private held: Array<() => void> = [];
  releaseHeld() {
    this.held.splice(0).forEach((release) => release());
  }
  onSend: ((controlId: string, payload: string) => void) | null = null;
  private textListeners = new Set<(controlId: string, value: string) => void>();
  private stateListeners = new Set<(state: SessionState) => void>();

  sendText(controlId: string, payload?: string, options?: SendTextOptions): Promise<void> {
    if (this.failSends) return Promise.reject(new Error("link down"));
    this.sent.push({ controlId, payload: payload ?? "", noArgument: payload === undefined, at: Date.now(), options });
    this.onSend?.(controlId, payload ?? "");
    if (this.hold) return new Promise<void>((resolve) => this.held.push(resolve));
    return Promise.resolve();
  }
  onText(listener: (controlId: string, value: string) => void) {
    this.textListeners.add(listener);
    return () => void this.textListeners.delete(listener);
  }
  onState(listener: (state: SessionState) => void) {
    this.stateListeners.add(listener);
    return () => void this.stateListeners.delete(listener);
  }
  emitText(controlId: string, value: string) {
    for (const l of [...this.textListeners]) l(controlId, value);
  }
  setState(state: SessionState) {
    this.state = state;
    for (const l of [...this.stateListeners]) l(state);
  }
  of(controlId: string): Sent[] {
    return this.sent.filter((s) => s.controlId === controlId);
  }
}

const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms);

async function runUntil(condition: () => boolean, stepMs = 100, maxMs = 3_600_000) {
  for (let t = 0; !condition(); t += stepMs) {
    if (t > maxMs) throw new Error("did not finish in time");
    await advance(stepMs);
  }
}

function fileOf(size: number, name = "data.bin") {
  const bytes = Uint8Array.from({ length: size }, (_, i) => (i * 31 + 7) & 255);
  return { name, bytes };
}

/** Block size the fake devices ask for: 340 base64 characters carry 255 bytes. */
const MAX = 340;
const BLOCK = 255;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_700_000_000_000);
});
afterEach(() => vi.useRealTimers());

/** An uploader with a scripted (manual) device: the tests send the device's messages themselves. */
function manual(options: Partial<UploadOptions> = {}) {
  const link = new FakeLink();
  const uploader = new FileUploader(link, { ...DEFAULT_UPLOAD_OPTIONS, ...options });
  const jobs: UploadJob[] = [];
  uploader.events.on("job", (j) => jobs.push(j));
  const token = () => uploader.job!.token;
  return {
    link,
    uploader,
    jobs,
    token,
    request: (offset: number, max = MAX, tok = token()) => link.emitText("CMDSFB", `${tok};${offset};${max}`),
    status: (status: string, received: number, message = "", tok = token()) =>
      link.emitText("CMDSFQ", `${status};${tok};/data.bin;${received};${message}`),
  };
}

describe("starting", () => {
  it("sends the start message with name, token, size and a 0x-prefixed CRC", async () => {
    const { link, uploader, token } = manual();
    const file = fileOf(1000);
    await uploader.start(file, "/data.bin");
    expect(link.of("CMDSFS")).toHaveLength(1);
    expect(link.of("CMDSFS")[0].payload).toBe(`/data.bin;${token()};U;1000;${formatCrc32(crc32(file.bytes))}`);
    expect(token()).toBe("1700000000000");
    expect(uploader.job).toMatchObject({ state: "starting", offset: 0, size: 1000 });
  });

  it("carries the origin of the upload in the job, and none by default", async () => {
    const plain = manual();
    await plain.uploader.start(fileOf(10), "/a");
    expect(plain.uploader.job!.origin).toBeNull();
    const layout = manual();
    await layout.uploader.start(fileOf(10), "/DashLayout_1.txt", { origin: "layout" });
    expect(layout.uploader.job!.origin).toBe("layout");
    expect(layout.jobs.every((j) => j.origin === "layout")).toBe(true);
  });

  it("sends a firmware upload under the name :OTA", async () => {
    const { link, uploader, token } = manual();
    const file = fileOf(500, "fw.bin");
    await uploader.start(file, ":OTA", { origin: "firmware" });
    expect(link.of("CMDSFS")[0].payload).toBe(`:OTA;${token()};U;500;${formatCrc32(crc32(file.bytes))}`);
    expect(uploader.job).toMatchObject({ target: ":OTA", origin: "firmware", fileName: "fw.bin" });
  });

  it("refuses to start when it cannot", async () => {
    const { link, uploader } = manual();
    await expect(uploader.start(fileOf(0), "/a")).rejects.toThrow(/empty/);
    await expect(uploader.start(fileOf(10), "a")).rejects.toThrow(/start with \//);
    await expect(uploader.start(fileOf(10), ":ota")).rejects.toThrow(/start with \//);
    await expect(uploader.start({ name: "big", bytes: new Uint8Array(16 * 1024 * 1024 + 1) }, "/big")).rejects.toThrow(/16 MiB/);
    link.state = "idle";
    await expect(uploader.start(fileOf(10), "/a")).rejects.toThrow(/Not connected/);
    link.state = "ready";
    await uploader.start(fileOf(10), "/a");
    await expect(uploader.start(fileOf(10), "/b")).rejects.toThrow(/already running/);
  });

  it("gives every upload its own token, even within the same millisecond", async () => {
    const { uploader, token, status } = manual();
    await uploader.start(fileOf(10), "/a");
    const first = token();
    status("ERROR", 0, "no");
    await uploader.start(fileOf(10), "/a"); // the clock has not moved
    expect(token()).not.toBe(first);
    expect(Number(token())).toBe(Number(first) + 1);
  });

  it("re-sends the start after startTimeoutMs, startRetries times, then fails and aborts", async () => {
    const { link, uploader, jobs } = manual();
    await uploader.start(fileOf(100), "/a");
    await advance(4999);
    expect(link.of("CMDSFS")).toHaveLength(1);
    await advance(1);
    expect(link.of("CMDSFS")).toHaveLength(2);
    expect(link.of("CMDSFS")[1].payload).toBe(link.of("CMDSFS")[0].payload); // same token
    await advance(5000);
    await advance(5000);
    expect(link.of("CMDSFS")).toHaveLength(4); // the start and three re-sends
    expect(uploader.busy).toBe(true);
    await advance(5000);
    expect(uploader.busy).toBe(false);
    expect(jobs[jobs.length - 1]).toMatchObject({ state: "error", message: "The device did not respond" });
    expect(link.of("CMDSFA")).toHaveLength(1);
    expect(link.of("CMDSFQ")).toHaveLength(0);
  });

  it("keeps trying to start when sending fails, and fails after the retries", async () => {
    const { link, uploader, jobs } = manual();
    link.failSends = true;
    await uploader.start(fileOf(100), "/a");
    await advance(20_000);
    expect(jobs[jobs.length - 1]).toMatchObject({ state: "error", message: "The device did not respond" });
  });
});

describe("answering block requests", () => {
  it("answers each request with the block at that offset, base64 encoded", async () => {
    const { link, uploader, token, request } = manual();
    const file = fileOf(600);
    await uploader.start(file, "/data.bin");
    request(0);
    request(255);
    request(510);
    await advance(0);
    const blocks = link.of("CMDSFB").map((s) => s.payload.split(";"));
    expect(blocks.map((b) => [b[0], b[1]])).toEqual([
      [token(), "0"],
      [token(), "255"],
      [token(), "510"],
    ]);
    expect(fromBase64(blocks[0][2])).toEqual(file.bytes.subarray(0, BLOCK));
    expect(fromBase64(blocks[1][2])).toEqual(file.bytes.subarray(255, 510));
    expect(fromBase64(blocks[2][2])).toEqual(file.bytes.subarray(510, 600)); // the short last block
    expect(blocks[0][2].length).toBeLessThanOrEqual(MAX);
  });

  it("answers a repeated request with the same block again", async () => {
    const { link, uploader, request } = manual();
    await uploader.start(fileOf(600), "/data.bin");
    request(255);
    await advance(0);
    request(255);
    await advance(0);
    const blocks = link.of("CMDSFB");
    expect(blocks).toHaveLength(2);
    expect(blocks[1].payload).toBe(blocks[0].payload);
  });

  it("uses the maximum of each request, down to 3 bytes for 4 characters", async () => {
    const { link, uploader, request } = manual();
    await uploader.start(fileOf(10), "/data.bin");
    request(0, 4);
    request(3, 7);
    await advance(0);
    expect(link.of("CMDSFB").map((s) => fromBase64(s.payload.split(";")[2])!.length)).toEqual([3, 3]);
  });

  it("fails and aborts when the device allows fewer than 4 characters", async () => {
    const { link, uploader, jobs, request } = manual();
    await uploader.start(fileOf(10), "/data.bin");
    request(0, 3);
    expect(jobs[jobs.length - 1]).toMatchObject({ state: "error" });
    expect(jobs[jobs.length - 1].message).toMatch(/only 3 characters/);
    expect(link.of("CMDSFA")).toHaveLength(1);
  });

  it("reports progress as the highest requested offset, never going back", async () => {
    const { uploader, request } = manual();
    await uploader.start(fileOf(1000), "/data.bin");
    expect(uploader.job!.state).toBe("starting");
    request(0);
    expect(uploader.job).toMatchObject({ state: "sending", offset: 0 });
    request(510);
    expect(uploader.job!.offset).toBe(510);
    request(255); // the device repeats an older request
    expect(uploader.job!.offset).toBe(510);
    request(765);
    expect(uploader.job!.offset).toBe(765);
  });

  it("ignores requests for another token or beyond the end of the file", async () => {
    const { link, uploader, request } = manual();
    await uploader.start(fileOf(100), "/data.bin");
    request(0, MAX, "999");
    request(101);
    await advance(0);
    expect(link.of("CMDSFB")).toHaveLength(0);
    expect(link.of("CMDSFA")).toHaveLength(0);
    expect(uploader.job!.state).toBe("starting");
  });

  it("ignores messages it cannot parse", async () => {
    const { link, uploader } = manual();
    await uploader.start(fileOf(100), "/data.bin");
    link.emitText("CMDSFB", "garbage");
    link.emitText("CMDSFQ", "BUSY;1;/f;1;");
    link.emitText("CMDSFX", "1;2;3");
    await advance(0);
    expect(link.of("CMDSFB")).toHaveLength(0);
    expect(uploader.job!.state).toBe("starting");
  });
});

describe("repeated block requests", () => {
  /** The device asks again and again for blocks it was already sent. */
  it("answers every repeat with the block, up to 10 in a row, and aborts on the 11th", async () => {
    const { link, uploader, jobs, request } = manual();
    await uploader.start(fileOf(1000), "/data.bin");
    request(255); // a new block
    await advance(0);
    for (let i = 1; i <= 10; i++) {
      request(255); // repeat number i
      await advance(0);
      expect(link.of("CMDSFB"), `after repeat ${i}`).toHaveLength(1 + i); // every one answered
    }
    expect(uploader.busy).toBe(true);
    const payloads = new Set(link.of("CMDSFB").map((b) => b.payload));
    expect(payloads.size).toBe(1); // always the same block

    request(255); // the 11th repeat
    await advance(0);
    expect(uploader.busy).toBe(false);
    expect(jobs[jobs.length - 1]).toMatchObject({ state: "error" });
    expect(jobs[jobs.length - 1].message).toMatch(/more than 10 times in a row.*offset 255.*aborted/);
    expect(link.of("CMDSFB")).toHaveLength(11); // nothing sent for the request that ended it
    expect(link.of("CMDSFA")).toHaveLength(1); // the device is told to drop the transfer
  });

  it("starts the count again at a request for a new block", async () => {
    const { link, uploader, request } = manual({ maxRepeatedRequests: 3 });
    await uploader.start(fileOf(2000), "/data.bin");
    request(0);
    for (let i = 0; i < 3; i++) request(0); // 3 repeats: allowed
    await advance(0);
    request(255); // a new block
    for (let i = 0; i < 3; i++) request(255);
    await advance(0);
    request(510);
    for (let i = 0; i < 3; i++) request(510);
    await advance(0);
    expect(uploader.busy).toBe(true);
    expect(link.of("CMDSFB")).toHaveLength(12);
    request(510); // a 4th in a row
    await advance(0);
    expect(uploader.busy).toBe(false);
  });

  it("counts requests for any block that was already sent, not only for the same one", async () => {
    const { link, uploader, request } = manual({ maxRepeatedRequests: 4 });
    await uploader.start(fileOf(2000), "/data.bin");
    request(0);
    request(255);
    request(510);
    for (const offset of [0, 255, 510, 255]) request(offset); // four old blocks in a row: allowed
    await advance(0);
    expect(uploader.busy).toBe(true);
    request(0); // the fifth
    await advance(0);
    expect(uploader.busy).toBe(false);
    expect(link.of("CMDSFA")).toHaveLength(1);
  });

  it("does not count requests that are ignored, or a status", async () => {
    const { uploader, request, status } = manual({ maxRepeatedRequests: 2 });
    await uploader.start(fileOf(1000), "/data.bin");
    request(255);
    request(255); // repeat 1
    request(255, MAX, "other-token");
    request(99_999); // beyond the end of the file
    status("ACTIVE", 255);
    await advance(0);
    request(255); // repeat 2
    await advance(0);
    expect(uploader.busy).toBe(true);
    request(255); // repeat 3
    await advance(0);
    expect(uploader.busy).toBe(false);
  });

  it("starts the count again after a reconnection", async () => {
    const { link, uploader, request } = manual({ maxRepeatedRequests: 2 });
    await uploader.start(fileOf(1000), "/data.bin");
    request(255);
    request(255);
    request(255); // 2 repeats
    await advance(0);
    link.setState("reconnecting");
    link.setState("ready");
    request(255); // the device asks for what it still needs: not a loop
    request(255);
    await advance(0);
    expect(uploader.busy).toBe(true);
    request(255);
    await advance(0);
    expect(uploader.busy).toBe(false);
  });
});

describe("no block request for 30 seconds", () => {
  it("aborts the upload, tells the device, and says why", async () => {
    const { link, uploader, jobs, request } = manual();
    await uploader.start(fileOf(1000), "/data.bin");
    request(255);
    await advance(29_999);
    expect(uploader.busy).toBe(true);
    await advance(1);
    expect(uploader.busy).toBe(false);
    expect(jobs[jobs.length - 1]).toMatchObject({
      state: "error",
      message: "The device sent no block request for 30 s. The upload was aborted.",
    });
    expect(link.of("CMDSFA")).toHaveLength(1);
    expect(link.of("CMDSFQ")).toHaveLength(2); // the ladder ran inside the 30 s: queries at 10 s and 20 s
  });

  it("is restarted by every block request, new or old", async () => {
    const { uploader, request } = manual();
    await uploader.start(fileOf(1000), "/data.bin");
    request(0);
    await advance(29_000);
    request(255); // a new block
    await advance(29_000);
    request(255); // an old one
    await advance(29_000);
    expect(uploader.busy).toBe(true);
    await advance(1_000);
    expect(uploader.busy).toBe(false);
  });

  it("is not extended by a status, nor by a request that is ignored", async () => {
    const { uploader, request, status } = manual();
    await uploader.start(fileOf(1000), "/data.bin");
    request(0);
    await advance(20_000);
    status("ACTIVE", 255); // progress shown by a status
    request(0, MAX, "other-token");
    request(99_999);
    await advance(9_999);
    expect(uploader.busy).toBe(true);
    await advance(1);
    expect(uploader.busy).toBe(false);
  });

  it("does not run before the first request (the start retries govern), nor while paused", async () => {
    const a = manual();
    await a.uploader.start(fileOf(1000), "/data.bin");
    await advance(6_000); // a start retry, not an abort
    expect(a.jobs[a.jobs.length - 1].state).toBe("starting");

    const b = manual();
    await b.uploader.start(fileOf(1000), "/data.bin");
    b.request(0);
    await advance(5_000);
    b.link.setState("reconnecting");
    await advance(120_000);
    expect(b.uploader.busy).toBe(true); // paused: no timer
    b.link.setState("ready"); // the start is sent again; the device has to ask for a block again
    await advance(10_000);
    expect(b.uploader.busy).toBe(true);
    b.request(0); // it does: the 30 s run from this request
    await advance(29_999);
    expect(b.uploader.busy).toBe(true);
    await advance(1);
    expect(b.uploader.busy).toBe(false);
  });

  it("does not hurt a cancel in progress", async () => {
    const { link, uploader, jobs, request, status } = manual();
    await uploader.start(fileOf(1000), "/data.bin");
    request(0);
    await advance(5_000);
    uploader.cancel();
    await advance(1);
    status("ABORTED", 0);
    expect(jobs[jobs.length - 1].state).toBe("cancelled");
    await advance(60_000);
    expect(link.of("CMDSFA")).toHaveLength(1);
  });

  it("honours a different setting", async () => {
    const { uploader, jobs, request } = manual({ noRequestTimeoutMs: 2_000 });
    await uploader.start(fileOf(1000), "/data.bin");
    request(0);
    await advance(2_000);
    expect(jobs[jobs.length - 1].message).toBe("The device sent no block request for 2 s. The upload was aborted.");
  });
});

describe("no polling while requests arrive", () => {
  it("never queries during five minutes of steady requests", async () => {
    const { link, uploader, request } = manual();
    const file = fileOf(60 * 255);
    await uploader.start(file, "/data.bin");
    for (let i = 0; i < 60; i++) {
      request(i * 255); // a request every 5 s, quiet timeout is 10 s
      await advance(5000);
    }
    expect(link.of("CMDSFQ")).toHaveLength(0);
    expect(link.of("CMDSFB")).toHaveLength(60);
    expect(uploader.busy).toBe(true);
  });
});

describe("the quiet ladder", () => {
  it("queries at quietTimeoutMs, then also re-sends the last block, and fails after maxQuietRetries", async () => {
    // With the 30 s rule out of the way, to see the whole ladder (the default ends it at 30 s).
    const { link, uploader, jobs, request } = manual({ noRequestTimeoutMs: 3_600_000 });
    await uploader.start(fileOf(1000), "/data.bin");
    request(255);
    await advance(0);
    const lastBlock = link.of("CMDSFB")[0].payload;

    await advance(9999);
    expect(link.of("CMDSFQ")).toHaveLength(0);
    await advance(1); // 10 s: first expiry, a query only
    expect(link.of("CMDSFQ")).toHaveLength(1);
    expect(link.of("CMDSFQ")[0].noArgument).toBe(true); // no argument at all, not an empty one
    expect(link.of("CMDSFB")).toHaveLength(1);

    await advance(10_000); // second expiry: query and the last block again
    expect(link.of("CMDSFQ")).toHaveLength(2);
    expect(link.of("CMDSFB")).toHaveLength(2);
    expect(link.of("CMDSFB")[1].payload).toBe(lastBlock);

    await advance(10_000); // third expiry
    expect(link.of("CMDSFQ")).toHaveLength(3);
    expect(link.of("CMDSFB")).toHaveLength(3);
    expect(uploader.busy).toBe(true);
    expect(link.of("CMDSFQ").every((q) => q.noArgument)).toBe(true); // every query, on every rung

    await advance(10_000); // the fourth: (maxQuietRetries + 1) x quietTimeoutMs of silence in all
    expect(uploader.busy).toBe(false);
    expect(jobs[jobs.length - 1]).toMatchObject({ state: "error", message: "The device stopped responding" });
    expect(link.of("CMDSFA")).toHaveLength(1);
    expect(link.of("CMDSFQ")).toHaveLength(3);
  });

  it("answers an ACTIVE reply by sending the block at the size the device reports", async () => {
    const { link, uploader, request, status } = manual();
    await uploader.start(fileOf(1000), "/data.bin");
    request(0);
    await advance(10_000); // query sent
    link.sent.length = 0;
    status("ACTIVE", 255); // the device has the first block, and its next request was lost
    await advance(0);
    expect(link.of("CMDSFB")).toHaveLength(1);
    expect(link.of("CMDSFB")[0].payload.split(";")[1]).toBe("255");
    expect(uploader.job!.offset).toBe(255);
  });

  it("answers an ACTIVE reply that shows our block was lost by sending that block again", async () => {
    const { link, uploader, request, status } = manual();
    await uploader.start(fileOf(1000), "/data.bin");
    request(255);
    await advance(10_000);
    link.sent.length = 0;
    status("ACTIVE", 0); // the device never got the block at 0 either
    await advance(0);
    expect(link.of("CMDSFB").map((s) => s.payload.split(";")[1])).toEqual(["0"]);
    expect(uploader.job!.offset).toBe(255); // progress never goes back
  });

  it("only keeps waiting when the device already has every byte", async () => {
    const { link, uploader, request, status } = manual();
    await uploader.start(fileOf(300), "/data.bin");
    request(255);
    await advance(10_000);
    link.sent.length = 0;
    status("ACTIVE", 300);
    await advance(0);
    expect(link.of("CMDSFB")).toHaveLength(0);
    expect(uploader.job!.offset).toBe(300);
  });

  it("does not act on an unsolicited ACTIVE status while requests are arriving", async () => {
    const { link, uploader, request, status } = manual();
    await uploader.start(fileOf(1000), "/data.bin");
    request(255);
    await advance(0);
    link.sent.length = 0;
    status("ACTIVE", 255);
    await advance(0);
    expect(link.sent).toHaveLength(0);
  });

  it("starts over after any request: the first rung is a query only again", async () => {
    const { link, uploader, request } = manual();
    await uploader.start(fileOf(1000), "/data.bin");
    request(0);
    await advance(20_000); // two expiries
    expect(link.of("CMDSFQ")).toHaveLength(2);
    request(255);
    await advance(9999);
    expect(link.of("CMDSFQ")).toHaveLength(2);
    link.sent.length = 0;
    await advance(1);
    expect(link.of("CMDSFQ")).toHaveLength(1);
    expect(link.of("CMDSFB")).toHaveLength(0); // a query only, no block yet
  });

  it("starts over when a status shows real progress", async () => {
    const { link, uploader, request, status } = manual({ noRequestTimeoutMs: 3_600_000 });
    await uploader.start(fileOf(2000), "/data.bin");
    request(0);
    await advance(20_000);
    status("ACTIVE", 510); // answered with the block at 510, and the ladder starts over
    link.sent.length = 0;
    await advance(9999);
    expect(link.sent).toHaveLength(0);
    await advance(1);
    expect(link.of("CMDSFQ")).toHaveLength(1);
    expect(link.of("CMDSFB")).toHaveLength(0); // the first rung is a query only
  });

  it("honours different settings", async () => {
    const { link, uploader, jobs, request } = manual({ quietTimeoutMs: 1000, maxQuietRetries: 1 });
    await uploader.start(fileOf(1000), "/data.bin");
    request(0);
    await advance(1000);
    expect(link.of("CMDSFQ")).toHaveLength(1);
    await advance(1000);
    expect(jobs[jobs.length - 1].state).toBe("error");
  });
});

describe("device statuses", () => {
  async function running() {
    const rig = manual();
    await rig.uploader.start(fileOf(1000), "/data.bin");
    rig.request(0);
    return rig;
  }

  it("OK completes the upload", async () => {
    const { uploader, status, jobs } = await running();
    status("OK", 1000);
    expect(jobs[jobs.length - 1]).toMatchObject({ state: "ok", offset: 1000 });
    expect(uploader.busy).toBe(false);
    expect(uploader.job!.finishedAt).not.toBeNull();
  });

  it("ERROR fails it with the device's message, which may contain semicolons", async () => {
    const { jobs, status } = await running();
    status("ERROR", 500, "flash full; 0 bytes left");
    expect(jobs[jobs.length - 1]).toMatchObject({ state: "error", message: "flash full; 0 bytes left" });
  });

  it("an ABORTED the user did not ask for is an error", async () => {
    const { jobs, status } = await running();
    status("ABORTED", 500, "button pressed");
    expect(jobs[jobs.length - 1]).toMatchObject({ state: "error", message: "Aborted by the device: button pressed" });
  });

  it("IDLE while sending means the device lost the transfer, but not while starting", async () => {
    const early = manual();
    await early.uploader.start(fileOf(1000), "/data.bin");
    early.status("IDLE", 0, "", "");
    expect(early.uploader.busy).toBe(true);

    const { jobs, status } = await running();
    status("IDLE", 0, "", "");
    expect(jobs[jobs.length - 1]).toMatchObject({ state: "error", message: "The device is idle: it lost the transfer" });
  });

  it("an ERROR while starting ends the upload at once", async () => {
    const { uploader, jobs, status } = manual();
    await uploader.start(fileOf(1000), "/data.bin");
    status("ERROR", 0, "bad file name");
    expect(jobs[jobs.length - 1]).toMatchObject({ state: "error", message: "bad file name" });
  });

  it("statuses of other transfers only update the device status", async () => {
    const { uploader, status, link } = await running();
    const seen: unknown[] = [];
    uploader.events.on("deviceStatus", (s) => seen.push(s));
    status("OK", 99, "", "other-token");
    status("ERROR", 99, "x", "other-token");
    link.emitText("CMDSFQ", "ACTIVE;other-token;/x;5;");
    expect(uploader.busy).toBe(true);
    expect(seen).toHaveLength(3);
    expect(uploader.deviceStatus).toMatchObject({ status: "ACTIVE", token: "other-token" });
  });
});

describe("cancelling", () => {
  async function running() {
    const rig = manual();
    await rig.uploader.start(fileOf(1000), "/data.bin");
    rig.request(0);
    await advance(0);
    rig.link.sent.length = 0;
    return rig;
  }

  it("sends the abort and ends when the device confirms", async () => {
    const { link, uploader, jobs, token, status } = await running();
    uploader.cancel();
    expect(uploader.job!.state).toBe("cancelling");
    expect(link.of("CMDSFA").map((s) => s.payload)).toEqual([token()]);
    status("ABORTED", 255);
    expect(jobs[jobs.length - 1]).toMatchObject({ state: "cancelled" });
    expect(uploader.busy).toBe(false);
  });

  it("sends no more blocks while cancelling", async () => {
    const { link, uploader, request } = await running();
    uploader.cancel();
    request(255);
    await advance(0);
    expect(link.of("CMDSFB")).toHaveLength(0);
  });

  it("sends the abort again after quietTimeoutMs when it was lost, then gives up unconfirmed", async () => {
    const { link, uploader, jobs } = await running();
    uploader.cancel();
    await advance(9999);
    expect(link.of("CMDSFA")).toHaveLength(1);
    await advance(1);
    expect(link.of("CMDSFA")).toHaveLength(2);
    await advance(10_000);
    await advance(10_000);
    expect(link.of("CMDSFA")).toHaveLength(4); // the abort and three re-sends
    expect(uploader.busy).toBe(true);
    await advance(10_000);
    expect(jobs[jobs.length - 1]).toMatchObject({ state: "cancelled", message: "Aborted; the device did not confirm" });
  });

  it("answers requests that still arrive with one abort per abortResendGapMs", async () => {
    const { link, uploader, request } = await running();
    uploader.cancel();
    link.sent.length = 0;
    request(255);
    await advance(500);
    request(255);
    expect(link.of("CMDSFA")).toHaveLength(0); // within the gap of the abort just sent
    await advance(600);
    request(255);
    request(255);
    expect(link.of("CMDSFA")).toHaveLength(1);
  });

  it("keeps answering requests of a transfer that was aborted and has finished", async () => {
    const { link, uploader, request, status } = await running();
    uploader.cancel();
    status("ABORTED", 255);
    link.sent.length = 0;
    await advance(1000);
    request(255);
    await advance(0);
    expect(link.of("CMDSFA")).toHaveLength(1);
    expect(link.of("CMDSFB")).toHaveLength(0);
  });

  it("abortNow ends an abort that waits for the device, and only then", async () => {
    const { link, uploader, jobs } = await running();
    uploader.abortNow(); // not aborting yet: nothing
    expect(uploader.busy).toBe(true);
    uploader.cancel();
    expect(uploader.job!.state).toBe("cancelling");
    uploader.abortNow();
    expect(uploader.busy).toBe(false);
    expect(jobs[jobs.length - 1]).toMatchObject({ state: "cancelled", message: "Aborted; the device was not waited for" });
    expect(link.of("CMDSFA")).toHaveLength(1);
    uploader.abortNow(); // nothing runs: nothing
    expect(jobs.filter((j) => j.state === "cancelled")).toHaveLength(1);
  });

  it("cancelling twice or when nothing runs does nothing", async () => {
    const { link, uploader } = await running();
    uploader.cancel();
    uploader.cancel();
    expect(link.of("CMDSFA")).toHaveLength(1);
    const idle = manual();
    idle.uploader.cancel();
    expect(idle.link.sent).toHaveLength(0);
  });
});

describe("the connection", () => {
  async function running() {
    const rig = manual();
    await rig.uploader.start(fileOf(1000), "/data.bin");
    rig.request(255);
    await advance(0);
    rig.link.sent.length = 0;
    return rig;
  }

  it("pauses on a link loss and resumes by re-sending the start, without a query", async () => {
    const { link, uploader, jobs, token } = await running();
    link.setState("reconnecting");
    expect(uploader.job).toMatchObject({ paused: true, state: "sending" });
    await advance(60_000); // no timers run while paused
    expect(link.sent).toHaveLength(0);
    expect(uploader.busy).toBe(true);

    link.setState("ready");
    await advance(0);
    expect(uploader.job!.paused).toBe(false);
    expect(link.of("CMDSFS")).toHaveLength(1);
    expect(link.of("CMDSFS")[0].payload.split(";")[1]).toBe(token());
    expect(link.of("CMDSFQ")).toHaveLength(0);
    expect(jobs[jobs.length - 1].state).toBe("sending");
  });

  it("carries on when the device asks for a block after the resumed start", async () => {
    const { link, uploader, request } = await running();
    link.setState("reconnecting");
    link.setState("ready");
    await advance(0);
    request(255);
    await advance(0);
    expect(link.of("CMDSFB")).toHaveLength(1);
    expect(uploader.busy).toBe(true);
  });

  it("fails when the reconnection ends in idle", async () => {
    const { link, jobs } = await running();
    link.setState("reconnecting");
    link.setState("idle");
    expect(jobs[jobs.length - 1]).toMatchObject({ state: "error", message: "Disconnected from the device" });
  });

  it("cancelling while disconnected ends it without telling the device", async () => {
    const { link, uploader, jobs } = await running();
    link.setState("reconnecting");
    uploader.cancel();
    expect(jobs[jobs.length - 1]).toMatchObject({ state: "cancelled" });
    expect(link.sent).toHaveLength(0);
  });

  it("re-sends the abort after the reconnection when it was cancelling", async () => {
    const { link, uploader } = await running();
    uploader.cancel();
    link.setState("reconnecting");
    link.sent.length = 0;
    link.setState("ready");
    await advance(0);
    expect(link.of("CMDSFA")).toHaveLength(1);
  });
});

describe("asking for the device's status", () => {
  it("queries with no argument at all when asked and idle", async () => {
    const { link, uploader } = manual();
    await uploader.queryStatus();
    expect(link.of("CMDSFQ")).toHaveLength(1);
    expect(link.of("CMDSFQ")[0].noArgument).toBe(true);
  });

  it("does not query while an upload runs, or when not ready", async () => {
    const { link, uploader } = manual();
    link.state = "reconnecting";
    await uploader.queryStatus();
    expect(link.sent).toHaveLength(0);
    link.state = "ready";
    await uploader.start(fileOf(10), "/a");
    link.sent.length = 0;
    await uploader.queryStatus();
    expect(link.sent).toHaveLength(0);
  });

  it("queries once after the link becomes ready, when no upload runs", async () => {
    const { link } = manual();
    link.setState("connecting");
    link.setState("ready");
    await advance(0);
    expect(link.of("CMDSFQ")).toHaveLength(1);
  });

  it("remembers the status the device reports", async () => {
    const { link, uploader } = manual();
    link.emitText("CMDSFQ", "ACTIVE;777;/other.bin;42;receiving");
    expect(uploader.deviceStatus).toMatchObject({ status: "ACTIVE", token: "777", sizeReceived: 42 });
  });
});

/** An uploader wired to the simulated device, optionally losing chosen messages. */
function rig(
  opts: {
    receiver?: Partial<ReceiverOptions>;
    options?: Partial<UploadOptions>;
    /** Lose this message from the app to the device (`n` counts messages of that control, from 1). */
    loseToDevice?: (controlId: string, payload: string, n: number) => boolean;
    loseToApp?: (controlId: string, payload: string, n: number) => boolean;
    /** One-way delay of every message; without it messages arrive in the next microtask. */
    latencyMs?: number;
  } = {},
) {
  const deliver = (fn: () => void) => (opts.latencyMs ? void setTimeout(fn, opts.latencyMs) : queueMicrotask(fn));
  const link = new FakeLink();
  const counts = { toDevice: new Map<string, number>(), toApp: new Map<string, number>() };
  const next = (map: Map<string, number>, key: string) => {
    const n = (map.get(key) ?? 0) + 1;
    map.set(key, n);
    return n;
  };
  const receiver = new SimulatedFileReceiver(
    (controlId, payload) => {
      if (opts.loseToApp?.(controlId, payload, next(counts.toApp, controlId))) return;
      deliver(() => link.emitText(controlId, payload));
    },
    { repeatRequestMs: null, ...opts.receiver },
  );
  link.onSend = (controlId, payload) => {
    if (opts.loseToDevice?.(controlId, payload, next(counts.toDevice, controlId))) return;
    deliver(() => receiver.handle(controlId, payload));
  };
  const uploader = new FileUploader(link, { ...DEFAULT_UPLOAD_OPTIONS, ...opts.options });
  return { link, receiver, uploader };
}

/** Size of the files of the two 20%-loss tests: 5 MiB, about 20,000 blocks. */
const LOSS_TEST_BYTES = 5 * 1024 * 1024;

describe("against the simulated device", () => {
  it("uploads a file and the device ends up with exactly its bytes, without a single query", async () => {
    const { link, receiver, uploader } = rig();
    const file = fileOf(20_000);
    await uploader.start(file, "/data.bin");
    await runUntil(() => !uploader.busy);
    expect(uploader.job).toMatchObject({ state: "ok", offset: 20_000 });
    expect(receiver.files.get("/data.bin")).toEqual(file.bytes);
    expect(link.of("CMDSFQ")).toHaveLength(0);
  });

  it("uploads a firmware image as :OTA", async () => {
    const { receiver, uploader } = rig();
    const file = fileOf(9000, "fw.bin");
    await uploader.start(file, ":OTA", { origin: "firmware" });
    await runUntil(() => !uploader.busy);
    expect(uploader.job).toMatchObject({ state: "ok", target: ":OTA" });
    expect(receiver.files.get(":OTA")).toEqual(file.bytes);
  });

  describe("compressed", () => {
    // Loads the WebAssembly module with real timers; under the fake ones it could not finish loading.
    beforeAll(async () => {
      await tampCompress(new Uint8Array([1, 2, 3]));
    });

    /** Compressible, like text. */
    const textFile = (size: number) => ({
      name: "text.txt",
      bytes: Uint8Array.from({ length: size }, (_, i) => 97 + ((i >> 3) % 7)),
    });

    it("sends tamp data, announces it in the start message, and the device ends up with the original file", async () => {
      const { link, receiver, uploader } = rig();
      const file = textFile(20_000);
      await uploader.start(file, "/t.txt", { compress: true });
      const job = uploader.job!;
      expect(job.compression).toEqual({ kind: "tamp", window: 10, uncompressedSize: 20_000 });
      expect(job.size).toBeLessThan(2000);
      expect(job.originalSize).toBe(20_000);
      expect(link.of("CMDSFS")[0].payload).toBe(
        `/t.txt;${job.token};T10-20000;${job.size};${formatCrc32(crc32(file.bytes))}`, // CRC of the file, not of the stream
      );
      await runUntil(() => !uploader.busy);
      expect(uploader.job).toMatchObject({ state: "ok", offset: job.size });
      expect(receiver.files.get("/t.txt")).toEqual(file.bytes);
    });

    it("sends the file as it is when compression is off", async () => {
      const { link, receiver, uploader } = rig();
      const file = textFile(5000);
      await uploader.start(file, "/t.txt", { compress: false });
      expect(link.of("CMDSFS")[0].payload.split(";").slice(2, 4)).toEqual(["U", "5000"]);
      await runUntil(() => !uploader.busy);
      expect(uploader.job).toMatchObject({ state: "ok", compression: { kind: "none" }, compressionNote: "" });
      expect(receiver.files.get("/t.txt")).toEqual(file.bytes);
    });

    it("sends the file as it is, saying so, when it does not get smaller", async () => {
      const { receiver, uploader } = rig();
      let x = 12345;
      const noise = Uint8Array.from({ length: 3000 }, () => ((x = (Math.imul(x, 1103515245) + 12345) >>> 0) >>> 16) & 255);
      await uploader.start({ name: "n.bin", bytes: noise }, "/n.bin", { compress: true });
      expect(uploader.job).toMatchObject({ compression: { kind: "none" }, size: 3000 });
      expect(uploader.job!.compressionNote).toMatch(/does not get smaller/);
      await runUntil(() => !uploader.busy);
      expect(receiver.files.get("/n.bin")).toEqual(noise);
    });

    it("completes through 20% message loss", async () => {
      const { receiver, uploader } = rig({
        receiver: { dropRate: 0.2, seed: 5, repeatRequestMs: 3000 },
        options: { startRetries: 50 },
      });
      const file = textFile(30_000);
      await uploader.start(file, "/t.txt", { compress: true });
      await runUntil(() => !uploader.busy);
      expect(uploader.job!.state).toBe("ok");
      expect(receiver.files.get("/t.txt")).toEqual(file.bytes);
    });

    it("the device reports an error when the stream does not decompress to the announced size", async () => {
      const sent: Array<[string, string]> = [];
      const receiver = new SimulatedFileReceiver((c, p) => sent.push([c, p]), { repeatRequestMs: null, blockMax: 4000 });
      const stream = await tampCompress(textFile(2000).bytes);
      receiver.handle("CMDSFS", `/x;9;T10-1999;${stream.length};0x00000000`);
      receiver.handle("CMDSFB", `9;0;${toBase64(stream)}`);
      await advance(0);
      expect(receiver.status).toBe("ERROR");
      expect(receiver.message).toBe("decompressed size mismatch");
      expect(receiver.files.size).toBe(0);
    });
  });

  it("works with the smallest blocks the protocol allows", async () => {
    const { receiver, uploader } = rig({ receiver: { blockMax: 4 } });
    const file = fileOf(30);
    await uploader.start(file, "/tiny.bin");
    await runUntil(() => !uploader.busy);
    expect(uploader.job!.state).toBe("ok");
    expect(receiver.files.get("/tiny.bin")).toEqual(file.bytes);
  });

  it("surfaces an error the device reports midway", async () => {
    const { uploader } = rig({ receiver: { failAtOffset: 1000, failMessage: "flash full" } });
    await uploader.start(fileOf(5000), "/data.bin");
    await runUntil(() => !uploader.busy);
    expect(uploader.job).toMatchObject({ state: "error", message: "flash full" });
  });

  it("recovers from a lost request of the device (it does not repeat it itself)", async () => {
    const { receiver, uploader, link } = rig({
      loseToApp: (c, _p, n) => c === "CMDSFB" && n === 4,
    });
    const file = fileOf(3000);
    await uploader.start(file, "/data.bin");
    await runUntil(() => !uploader.busy);
    expect(uploader.job!.state).toBe("ok");
    expect(receiver.files.get("/data.bin")).toEqual(file.bytes);
    expect(link.of("CMDSFQ").length).toBeGreaterThanOrEqual(1);
  });

  it("recovers from a lost block of ours", async () => {
    const { receiver, uploader } = rig({ loseToDevice: (c, _p, n) => c === "CMDSFB" && n === 3 });
    const file = fileOf(3000);
    await uploader.start(file, "/data.bin");
    await runUntil(() => !uploader.busy);
    expect(uploader.job!.state).toBe("ok");
    expect(receiver.files.get("/data.bin")).toEqual(file.bytes);
  });

  it("recovers from a lost query together with a lost request", async () => {
    const { receiver, uploader } = rig({
      loseToApp: (c, _p, n) => c === "CMDSFB" && n === 3,
      loseToDevice: (c, _p, n) => c === "CMDSFQ" && n === 1,
    });
    const file = fileOf(3000);
    await uploader.start(file, "/data.bin");
    await runUntil(() => !uploader.busy);
    expect(uploader.job!.state).toBe("ok");
    expect(receiver.files.get("/data.bin")).toEqual(file.bytes);
  });

  it("recovers from a lost reply to the query", async () => {
    const { receiver, uploader } = rig({
      loseToApp: (c, p, n) => (c === "CMDSFB" && n === 3) || (c === "CMDSFQ" && p.startsWith("ACTIVE") && n === 1),
    });
    const file = fileOf(3000);
    await uploader.start(file, "/data.bin");
    await runUntil(() => !uploader.busy);
    expect(uploader.job!.state).toBe("ok");
    expect(receiver.files.get("/data.bin")).toEqual(file.bytes);
  });

  it("recovers from a lost final OK by querying", async () => {
    // The first status the device sends by itself is the final OK.
    const { receiver, uploader, link } = rig({
      loseToApp: (c, p, n) => c === "CMDSFQ" && p.startsWith("OK") && n === 1,
    });
    const file = fileOf(3000);
    await uploader.start(file, "/data.bin");
    await runUntil(() => !uploader.busy);
    expect(uploader.job!.state).toBe("ok");
    expect(receiver.files.get("/data.bin")).toEqual(file.bytes);
    expect(link.of("CMDSFQ")).toHaveLength(1);
  });

  it("recovers from a lost start through the start retries", async () => {
    const { receiver, uploader } = rig({ loseToDevice: (c, _p, n) => c === "CMDSFS" && n <= 2 });
    const file = fileOf(1000);
    await uploader.start(file, "/data.bin");
    await runUntil(() => !uploader.busy);
    expect(uploader.job!.state).toBe("ok");
    expect(receiver.files.get("/data.bin")).toEqual(file.bytes);
  });

  it("cancels, and the device ends up aborted", async () => {
    const { receiver, uploader } = rig({ latencyMs: 20 });
    await uploader.start(fileOf(20_000), "/data.bin");
    await advance(500);
    expect(uploader.job!.offset).toBeGreaterThan(0);
    uploader.cancel();
    await runUntil(() => !uploader.busy);
    expect(uploader.job!.state).toBe("cancelled");
    expect(receiver.status).toBe("ABORTED");
    expect(receiver.files.size).toBe(0);
  });

  it("cancels even when the abort is lost the first time", async () => {
    const { receiver, uploader } = rig({ latencyMs: 20, loseToDevice: (c, _p, n) => c === "CMDSFA" && n === 1 });
    await uploader.start(fileOf(20_000), "/data.bin");
    await advance(500);
    expect(uploader.job!.offset).toBeGreaterThan(0);
    uploader.cancel();
    await runUntil(() => !uploader.busy);
    expect(uploader.job!.state).toBe("cancelled");
    expect(receiver.status).toBe("ABORTED");
  });

  it("stops when the device goes silent for good", async () => {
    const { uploader, link } = rig({ receiver: { stallAtOffset: 510 } });
    await uploader.start(fileOf(5000), "/data.bin");
    await runUntil(() => !uploader.busy);
    expect(uploader.job).toMatchObject({ state: "error", message: "The device sent no block request for 30 s. The upload was aborted." });
    expect(link.of("CMDSFQ")).toHaveLength(2);
  });

  it("completes under 20% random loss in both directions, for several seeds", async () => {
    for (const seed of [1, 2, 3]) {
      const { receiver, uploader } = rig({
        receiver: { dropRate: 0.2, seed, repeatRequestMs: 3000, maxRepeats: 1000, delay: SLOW_LINK_DELAY, capacity: LOSS_TEST_BYTES },
      });
      const file = fileOf(LOSS_TEST_BYTES);
      await uploader.start(file, "/data.bin");
      await runUntil(() => !uploader.busy, 500, 48 * 3_600_000);
      expect(uploader.job!.state, `seed ${seed}`).toBe("ok");
      expect(receiver.files.get("/data.bin"), `seed ${seed}`).toEqual(file.bytes);
      const lost = receiver.log.filter((l) => l.dropped);
      expect(lost.some((l) => l.direction === "in"), `seed ${seed}: some app messages lost`).toBe(true);
      expect(lost.some((l) => l.direction === "out"), `seed ${seed}: some device messages lost`).toBe(true);
      receiver.dispose();
    }
  }, 900_000);

  it("completes under heavy loss when the device never repeats its own requests", async () => {
    // The 30 s rule would end such a transfer sooner than the ladder can mend it, so it is set aside here.
    const { receiver, uploader } = rig({
      receiver: { dropRate: 0.2, seed: 11, repeatRequestMs: null, delay: SLOW_LINK_DELAY, capacity: LOSS_TEST_BYTES },
      // Over 4000 blocks there are many losses, and with the default ladder (4 rungs) one of them fails every
      // rung in a row sooner or later: patience is raised so that this tests the repair, not the limit.
      options: { noRequestTimeoutMs: 24 * 3_600_000, maxQuietRetries: 20 },
    });
    const file = fileOf(LOSS_TEST_BYTES);
    await uploader.start(file, "/data.bin");
    await runUntil(() => !uploader.busy, 500, 48 * 3_600_000);
    expect(uploader.job!.state, uploader.job!.message).toBe("ok");
    expect(receiver.files.get("/data.bin")).toEqual(file.bytes);
    expect(receiver.log.filter((l) => l.dropped).length).toBeGreaterThan(0);
  }, 900_000);

  it("base64 helpers used above agree with each other", () => {
    expect(fromBase64(toBase64(Uint8Array.from([1, 2, 3, 4])))).toEqual(Uint8Array.from([1, 2, 3, 4]));
  });
});

describe("messages that go stale while writes ahead of them are slow", () => {
  it("lets block replies and status queries be withdrawn once the upload has ended, and not before", async () => {
    const m = manual();
    await m.uploader.start(fileOf(1000), "/data.bin");
    m.request(0);
    const block = m.link.of("CMDSFB")[0];
    expect(block.options?.skipIf?.()).toBe(false); // still running: the reply must go out
    m.status("ERROR", 0, "Timed out waiting for data");
    expect(m.uploader.job!.state).toBe("error");
    expect(block.options?.skipIf?.()).toBe(true); // ended: a late reply is pointless
  });

  it("withdraws the replies of an upload that ended, not those of the next upload", async () => {
    const m = manual();
    await m.uploader.start(fileOf(1000), "/data.bin");
    m.request(0);
    const old = m.link.of("CMDSFB")[0];
    m.status("ERROR", 0, "x");
    await m.uploader.start(fileOf(1000), "/data.bin");
    m.request(0);
    const fresh = m.link.of("CMDSFB")[1];
    expect(old.options?.skipIf?.()).toBe(true);
    expect(fresh.options?.skipIf?.()).toBe(false);
  });

  it("never withdraws the start or the abort", async () => {
    const m = manual();
    await m.uploader.start(fileOf(1000), "/data.bin");
    m.request(0);
    await m.uploader.cancel();
    expect(m.link.of("CMDSFS")[0].options).toBeUndefined();
    expect(m.link.of("CMDSFA").length).toBeGreaterThan(0);
    for (const a of m.link.of("CMDSFA")) expect(a.options).toBeUndefined();
  });
});

describe("bytes sent more than once, and the speed", () => {
  it("counts the part of a block that had been sent before, and nothing for new blocks", async () => {
    const m = manual();
    await m.uploader.start(fileOf(1000), "/data.bin");
    m.request(0);
    m.request(BLOCK);
    expect(m.uploader.job!.resentBytes).toBe(0);
    m.request(BLOCK); // asked again: the same block goes out again
    expect(m.uploader.job!.resentBytes).toBe(BLOCK);
    m.request(0); // an old block again
    expect(m.uploader.job!.resentBytes).toBe(2 * BLOCK);
    m.request(2 * BLOCK); // new
    expect(m.uploader.job!.resentBytes).toBe(2 * BLOCK);
  });

  it("counts a block re-sent after silence, and only the overlap of a block that starts earlier", async () => {
    const m = manual({ quietTimeoutMs: 1000, noRequestTimeoutMs: 600_000 });
    await m.uploader.start(fileOf(2000), "/data.bin");
    m.request(0);
    await advance(2000); // second quiet expiry: the last block is sent again
    expect(m.uploader.job!.resentBytes).toBe(BLOCK);
    m.request(100); // 255 bytes from 100: the part up to 255 had been sent
    expect(m.uploader.job!.resentBytes).toBe(BLOCK + (BLOCK - 100));
  });

  it("starts the speed at the first block request and reports it from the progress", async () => {
    const m = manual();
    await m.uploader.start(fileOf(5000), "/data.bin");
    expect(m.uploader.job!.rate).toBeNull();
    await advance(700); // the handshake takes time that must not count
    m.request(0);
    await advance(1000);
    m.request(BLOCK);
    const now = Date.now();
    expect(rateAt(m.uploader.job!.rate, now)).toBeCloseTo(BLOCK, 3);
    await advance(3000); // nothing comes in: the speed falls
    expect(rateAt(m.uploader.job!.rate, Date.now())!).toBeLessThan(BLOCK / 3);
  });
});

