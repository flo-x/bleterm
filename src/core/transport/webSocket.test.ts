import { describe, expect, it } from "vitest";
import {
  WebSocketTransport,
  resolveServerUrl,
  type SocketLike,
  type WebSocketTransportOptions,
} from "./webSocket";
import { DELAY_DEFAULT, PROTOCOL_VERSION, decodeBinaryFrame, encodeDataFrame } from "./wire";

/** In-memory server end of a socket: records what the client sent and pushes messages back. */
class FakeSocket implements SocketLike {
  binaryType = "blob";
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  readonly sent: (string | Uint8Array)[] = [];
  closed = false;
  /** Called for every client message; the test decides the reply. */
  handler: (message: string | Uint8Array, socket: FakeSocket) => void = () => undefined;

  send(data: string | Uint8Array) {
    this.sent.push(data);
    queueMicrotask(() => this.handler(data, this));
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    queueMicrotask(() => this.onclose?.());
  }
  open() {
    this.onopen?.();
  }
  push(data: unknown) {
    this.onmessage?.({ data: typeof data === "object" && !(data instanceof Uint8Array) ? JSON.stringify(data) : data });
  }
}

interface SetupOptions extends Omit<WebSocketTransportOptions, "createSocket"> {
  /** What the server sends when the socket opens; `null` for silence. Default: `hello`. */
  greeting?: object | null;
}

function setup(handler?: FakeSocket["handler"], options: SetupOptions = {}) {
  const sockets: FakeSocket[] = [];
  const { greeting = { event: "hello", data: { protocol: PROTOCOL_VERSION } }, ...transportOptions } = options;
  const transport = new WebSocketTransport("ws://test/ws", {
    ...transportOptions,
    createSocket: () => {
      const socket = new FakeSocket();
      if (handler) socket.handler = handler;
      sockets.push(socket);
      queueMicrotask(() => {
        socket.open();
        if (greeting) socket.push(greeting);
      });
      return socket;
    },
  });
  return { transport, sockets };
}

const LINK = {
  id: "AA:BB",
  name: "DashIO_x",
  mtu: 253,
  maxWrite: 250,
  writeWithResponse: false,
  notifyUuid: "n",
  writeUuid: "w",
  properties: "",
};

/** Replies ok to JSON requests: a LinkInfo to `connect`, nothing to the rest. */
const okHandler: FakeSocket["handler"] = (message, socket) => {
  if (typeof message === "string") {
    const req = JSON.parse(message);
    socket.push({ id: req.id, ok: true, result: req.method === "connect" ? LINK : null });
  } else {
    const frame = decodeBinaryFrame(message);
    if (frame.kind === "write") {
      socket.push({
        id: frame.requestId,
        ok: true,
        result: { bytes: frame.bytes.length, chunks: 1, chunkSize: 250, elapsedMs: 1 },
      });
    }
  }
};

describe("WebSocketTransport", () => {
  it("sends requests as JSON and resolves with the result", async () => {
    const { transport, sockets } = setup(okHandler);
    await transport.startScan();
    const link = await transport.connect("AA:BB");
    expect(link).toEqual(LINK);
    expect(sockets).toHaveLength(1);
    expect(sockets[0].binaryType).toBe("arraybuffer");
    expect(sockets[0].sent.map((m) => JSON.parse(m as string))).toEqual([
      { method: "startScan", id: 1 },
      { method: "connect", params: { id: "AA:BB" }, id: 2 },
    ]);
  });

  it("sends writes as binary frames with default options", async () => {
    const { transport, sockets } = setup(okHandler);
    const report = await transport.write(Uint8Array.from([1, 2, 3]));
    expect(report.bytes).toBe(3);
    expect(decodeBinaryFrame(sockets[0].sent[0] as Uint8Array)).toMatchObject({
      kind: "write",
      chunkSize: 0,
      chunkDelayMs: DELAY_DEFAULT,
      bytes: Uint8Array.from([1, 2, 3]),
    });
  });

  it("passes chunk options, including a zero delay", async () => {
    const { transport, sockets } = setup(okHandler);
    await transport.write(new Uint8Array(5), { chunkSize: 20, chunkDelayMs: 0 });
    expect(decodeBinaryFrame(sockets[0].sent[0] as Uint8Array)).toMatchObject({ chunkSize: 20, chunkDelayMs: 0 });
  });

  it("rejects with the server's error text", async () => {
    const { transport } = setup((message, socket) => {
      socket.push({ id: JSON.parse(message as string).id, ok: false, error: "Bluetooth is off" });
    });
    await expect(transport.startScan()).rejects.toThrow("Bluetooth is off");
  });

  it("delivers device events and binary data to listeners until they unsubscribe", async () => {
    const { transport, sockets } = setup(okHandler);
    const devices: string[] = [];
    const chunks: number[][] = [];
    const offDevice = await transport.onDevice((d) => devices.push(d.name));
    await transport.onData((b) => chunks.push([...b]));
    await transport.startScan();
    const s = sockets[0];
    s.push({ event: "device", data: { id: "1", name: "DashIO_a", rssi: -50, dashioService: true } });
    s.push(encodeDataFrame(Uint8Array.from([7, 8])));
    offDevice();
    s.push({ event: "device", data: { id: "2", name: "DashIO_b", rssi: null, dashioService: true } });
    expect(devices).toEqual(["DashIO_a"]);
    expect(chunks).toEqual([[7, 8]]);
  });

  it("forwards a disconnected event from the server", async () => {
    const { transport, sockets } = setup(okHandler);
    const dropped: string[] = [];
    await transport.onDisconnected((id) => dropped.push(id));
    await transport.connect("AA:BB");
    sockets[0].push({ event: "disconnected", data: { id: "AA:BB" } });
    expect(dropped).toEqual(["AA:BB"]);
  });

  it("fails calls in flight and reports the link dropped when the socket closes", async () => {
    const { transport, sockets } = setup((message, socket) => {
      const req = JSON.parse(message as string);
      if (req.method === "connect") socket.push({ id: req.id, ok: true, result: LINK });
      // `startScan` is never answered.
    });
    const dropped: string[] = [];
    await transport.onDisconnected((id) => dropped.push(id));
    await transport.connect("AA:BB");
    const scan = transport.startScan();
    await Promise.resolve();
    await Promise.resolve();
    sockets[0].close();
    await expect(scan).rejects.toThrow(/lost/);
    expect(dropped).toEqual(["AA:BB"]);
  });

  it("opens a new socket on the next call after a loss", async () => {
    const { transport, sockets } = setup(okHandler);
    await transport.startScan();
    sockets[0].close();
    await Promise.resolve();
    await Promise.resolve();
    await transport.startScan();
    expect(sockets).toHaveLength(2);
  });

  it("reports an unreachable server", async () => {
    const sockets: FakeSocket[] = [];
    const transport = new WebSocketTransport("ws://nowhere/ws", {
      createSocket: () => {
        const socket = new FakeSocket();
        sockets.push(socket);
        queueMicrotask(() => socket.close());
        return socket;
      },
    });
    await expect(transport.startScan()).rejects.toThrow("Cannot reach the bleterm server at ws://nowhere/ws");
    await expect(transport.startScan()).rejects.toThrow(/Cannot reach/);
    expect(sockets).toHaveLength(2);
  });

  it("shares one socket between concurrent first calls", async () => {
    const { transport, sockets } = setup(okHandler);
    await Promise.all([transport.startScan(), transport.stopScan()]);
    expect(sockets).toHaveLength(1);
  });

  it("refuses a server that speaks another protocol version", async () => {
    const { transport, sockets } = setup(okHandler, {
      greeting: { event: "hello", data: { protocol: PROTOCOL_VERSION + 1 } },
    });
    await expect(transport.startScan()).rejects.toThrow(/protocol version/);
    expect(sockets[0].closed).toBe(true);
    expect(sockets[0].sent).toHaveLength(0);
  });

  it("gives up on a server that never greets", async () => {
    const { transport, sockets } = setup(okHandler, { greeting: null, handshakeTimeoutMs: 20 });
    await expect(transport.startScan()).rejects.toThrow(/did not answer/);
    expect(sockets[0].closed).toBe(true);
  });
});

const BUSY = { event: "busy", data: { peer: "192.168.1.9", since: 1_700_000_000_000 } };

/** Replies to `takeover` with hello, like the server; other messages as `okHandler`. */
const takeoverHandler: FakeSocket["handler"] = (message, socket) => {
  if (typeof message === "string" && JSON.parse(message).method === "takeover") {
    socket.push({ event: "hello", data: { protocol: PROTOCOL_VERSION } });
  } else {
    okHandler(message, socket);
  }
};

describe("WebSocketTransport when the device is in use", () => {
  it("sends nothing until the user confirms, then takes over and works normally", async () => {
    let answer: (yes: boolean) => void = () => undefined;
    const asked: unknown[] = [];
    const { transport, sockets } = setup(takeoverHandler, {
      greeting: BUSY,
      confirmTakeover: (info) => {
        asked.push(info);
        return new Promise((resolve) => (answer = resolve));
      },
    });
    const scan = transport.startScan();
    await new Promise((r) => setTimeout(r, 10));
    expect(asked).toEqual([BUSY.data]);
    expect(sockets[0].sent).toHaveLength(0);

    answer(true);
    await scan;
    expect(sockets[0].sent.map((m) => JSON.parse(m as string))).toEqual([
      { method: "takeover" },
      { method: "startScan", id: 1 },
    ]);
  });

  it("is refused, and closes the socket, when the user declines", async () => {
    const { transport, sockets } = setup(takeoverHandler, { greeting: BUSY, confirmTakeover: async () => false });
    await expect(transport.startScan()).rejects.toThrow(/192\.168\.1\.9/);
    expect(sockets[0].closed).toBe(true);
    expect(sockets[0].sent).toHaveLength(0);
  });

  it("is refused when nobody can be asked", async () => {
    const { transport, sockets } = setup(takeoverHandler, { greeting: BUSY });
    await expect(transport.startScan()).rejects.toThrow(/in use by another client/);
    expect(sockets[0].sent).toHaveLength(0);
  });

  it("asks again on the next call after a refusal", async () => {
    let calls = 0;
    const { transport, sockets } = setup(takeoverHandler, {
      greeting: BUSY,
      confirmTakeover: async () => ++calls > 1,
    });
    await expect(transport.startScan()).rejects.toThrow();
    await transport.startScan();
    expect(calls).toBe(2);
    expect(sockets).toHaveLength(2);
  });

  it("withdraws the question and reports it when the server closes the socket meanwhile", async () => {
    let signal: AbortSignal | undefined;
    const { transport, sockets } = setup(takeoverHandler, {
      greeting: BUSY,
      confirmTakeover: (_info, s) => {
        signal = s;
        return new Promise(() => undefined);
      },
    });
    const scan = transport.startScan();
    await new Promise((r) => setTimeout(r, 10));
    sockets[0].close();
    await expect(scan).rejects.toThrow(/before the takeover was confirmed/);
    expect(signal?.aborted).toBe(true);
  });

  it("does not send takeover when the socket closed while the user was answering", async () => {
    let answer: (yes: boolean) => void = () => undefined;
    const { transport, sockets } = setup(takeoverHandler, {
      greeting: BUSY,
      confirmTakeover: () => new Promise((resolve) => (answer = resolve)),
    });
    const scan = transport.startScan();
    await new Promise((r) => setTimeout(r, 10));
    sockets[0].close();
    await expect(scan).rejects.toThrow();
    answer(true);
    await new Promise((r) => setTimeout(r, 10));
    expect(sockets[0].sent).toHaveLength(0);
  });

  it("stays unusable after another client took the device, until the page is reloaded", async () => {
    const replaced: string[] = [];
    const dropped: string[] = [];
    const { transport, sockets } = setup(okHandler, { onReplaced: (by) => replaced.push(by) });
    await transport.onDisconnected((id) => dropped.push(id));
    await transport.connect("AA:BB");

    sockets[0].push({ event: "replaced", data: { by: "10.0.0.7" } });
    sockets[0].close();
    await Promise.resolve();
    await Promise.resolve();

    expect(replaced).toEqual(["10.0.0.7"]);
    expect(dropped).toEqual(["AA:BB"]);
    await expect(transport.startScan()).rejects.toThrow(/10\.0\.0\.7.*reload/);
    expect(sockets).toHaveLength(1); // no new socket, so no new prompt and no stealing back
  });
});

describe("resolveServerUrl", () => {
  const page = { protocol: "https:", host: "box.local:8443", search: "" };

  it("defaults to /ws on the page origin, secure when the page is", () => {
    expect(resolveServerUrl(page)).toBe("wss://box.local:8443/ws");
    expect(resolveServerUrl({ ...page, protocol: "http:", host: "box:8080" })).toBe("ws://box:8080/ws");
  });

  it("prefers ?server= over the build-time value", () => {
    expect(resolveServerUrl({ ...page, search: "?server=ws://other/x" }, "ws://env/y")).toBe("ws://other/x");
    expect(resolveServerUrl(page, "ws://env/y")).toBe("ws://env/y");
  });
});
