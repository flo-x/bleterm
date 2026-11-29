import { describe, expect, it } from "vitest";
import { Session } from "../session/session";
import { SimulatedTransport, type SimulatorOptions } from "../transport/simulated";
import { layoutFile, layoutTarget, LAYOUT_ORIGIN, prepareLayout } from "./layout";
import { DEFAULT_UPLOAD_OPTIONS } from "./options";
import { FileUploader, sessionLink, type UploadJob } from "./uploader";

const FAST = {
  whoTimeoutMs: 200,
  connectTimeoutMs: 200,
  statusTimeoutMs: 200,
  statusSettleMs: 30,
  commandListTimeoutMs: 100,
  reconnectWindowMs: 600,
  reconnectRetryMs: 20,
  chunkDelayMs: 0,
};

async function waitUntil(condition: () => boolean, timeoutMs = 4000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error("Timed out waiting for condition");
    await new Promise((r) => setTimeout(r, 2));
  }
}

async function connected(sim: Partial<SimulatorOptions> = {}) {
  const device = new SimulatedTransport({ replyDelayMs: 1, ...sim });
  const session = await Session.create(device, FAST);
  await session.startScan();
  await waitUntil(() => session.devices.length > 0);
  await session.connect(device.options.id);
  const uploader = new FileUploader(sessionLink(session), {
    ...DEFAULT_UPLOAD_OPTIONS,
    startTimeoutMs: 300,
    quietTimeoutMs: 300,
  });
  const jobs: UploadJob[] = [];
  uploader.events.on("job", (j) => jobs.push(j));
  return { device, session, uploader, jobs };
}

const file = (size: number) => ({ name: "blob.bin", bytes: Uint8Array.from({ length: size }, (_, i) => (i * 13 + 5) & 255) });

describe("uploading through a Session", () => {
  it("delivers the file to the simulated device over the real message path", async () => {
    const { device, uploader } = await connected();
    const data = file(3000);
    await uploader.start(data, "/blob.bin");
    await waitUntil(() => !uploader.busy);
    expect(uploader.job).toMatchObject({ state: "ok", offset: 3000 });
    expect(device.fileReceiver.files.get("/blob.bin")).toEqual(data.bytes);
    // The messages on the wire are TEXT messages with the device's Device_ID.
    expect(device.received.some((l) => l.startsWith(`\t${device.options.deviceId}\tTEXT\tCMDSFS\t/blob.bin;`))).toBe(true);
    expect(device.received.filter((l) => l.includes("\tTEXT\tCMDSFQ")).length).toBe(0);
  });

  it("emits the device's text messages as events", async () => {
    const { session, device } = await connected();
    const seen: Array<[string, string]> = [];
    session.events.on("text", (t) => seen.push([t.controlId, t.value]));
    device.fileReceiver.handle("CMDSFQ", "");
    await waitUntil(() => seen.length > 0);
    expect(seen[0][0]).toBe("CMDSFQ");
    expect(seen[0][1]).toMatch(/^IDLE;/);
  });

  it("recovers from lost messages end to end", async () => {
    const { device, uploader } = await connected({ fileTransfer: { dropRate: 0.15, seed: 3, repeatRequestMs: 150 } });
    const data = file(2000);
    await uploader.start(data, "/blob.bin");
    await waitUntil(() => !uploader.busy, 20_000);
    expect(uploader.job!.state).toBe("ok");
    expect(device.fileReceiver.files.get("/blob.bin")).toEqual(data.bytes);
  }, 30_000);

  it("pauses when the link drops and carries on after the reconnection", async () => {
    const { device, session, uploader } = await connected({ fileTransfer: { repeatRequestMs: 100 } });
    const data = file(40_000);
    await uploader.start(data, "/blob.bin");
    await waitUntil(() => uploader.job!.offset > 2000);
    device.goOutOfRange();
    await waitUntil(() => session.state === "reconnecting");
    expect(uploader.job).toMatchObject({ paused: true, state: "sending" });
    device.comeBackInRange();
    await waitUntil(() => session.state === "ready");
    await waitUntil(() => !uploader.busy, 20_000);
    expect(uploader.job!.state).toBe("ok");
    expect(device.fileReceiver.files.get("/blob.bin")).toEqual(data.bytes);
  }, 30_000);

  it("uploads a layout typed as text, as /DashLayout_<version>.txt, through the same path", async () => {
    const { device, uploader } = await connected();
    const text = "layout v1\n  panel: 1\n  label: Température €\n";
    await uploader.start(layoutFile(text, "12"), layoutTarget("12"), { origin: LAYOUT_ORIGIN });
    await waitUntil(() => !uploader.busy);
    expect(uploader.job).toMatchObject({ state: "ok", origin: "layout", target: "/DashLayout_12.txt" });
    const received = device.fileReceiver.files.get("/DashLayout_12.txt");
    expect(new TextDecoder().decode(received)).toBe(text);
    // The start message names the file as the device must see it.
    expect(device.received.some((l) => l.includes("\tTEXT\tCMDSFS\t/DashLayout_12.txt;"))).toBe(true);
  });

  it("sends the cleaned base-64 text of a messy multi-line input, and only that", async () => {
    const { device, uploader } = await connected();
    const prepared = prepareLayout('  "QUJD REVG"  \r\n\t"R0hJ"\n\n   "SktM"   ');
    if (!prepared.ok) throw new Error(prepared.problem);
    await uploader.start(layoutFile(prepared.value, "4"), layoutTarget("4"), { origin: LAYOUT_ORIGIN });
    await waitUntil(() => !uploader.busy);
    expect(uploader.job).toMatchObject({ state: "ok", size: 16 });
    expect(new TextDecoder().decode(device.fileReceiver.files.get("/DashLayout_4.txt"))).toBe("QUJDREVGR0hJSktM");
  });

  it("sends a version typed with leading zeros as a plain number", async () => {
    const { device, uploader } = await connected();
    await uploader.start(layoutFile("x", "007"), layoutTarget("007"), { origin: LAYOUT_ORIGIN });
    await waitUntil(() => !uploader.busy);
    expect(uploader.job).toMatchObject({ state: "ok", fileName: "DashLayout_7.txt", target: "/DashLayout_7.txt" });
    expect([...device.fileReceiver.files.keys()]).toEqual(["/DashLayout_7.txt"]);
  });

  it("sends the status query with no argument at all", async () => {
    const { device, uploader } = await connected();
    device.received.length = 0;
    await uploader.queryStatus();
    await waitUntil(() => device.received.some((l) => l.includes("CMDSFQ")));
    const id = device.options.deviceId;
    // Device ID, type, control and nothing after it: not even a tab for an empty argument.
    expect(device.received.filter((l) => l.includes("CMDSFQ"))).toEqual([`\t${id}\tTEXT\tCMDSFQ`]);
  });

  it("sendText needs a ready link", async () => {
    const device = new SimulatedTransport({ replyDelayMs: 1 });
    const session = await Session.create(device, FAST);
    await expect(session.sendText("CMDSFQ")).rejects.toThrow("Not connected");
  });
});
