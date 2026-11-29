import type { DeviceSeen, LinkInfo, Transport, Unlisten, WriteOptions, WriteReport } from "./types";
import {
  DEFAULT_WS_PATH,
  DELAY_DEFAULT,
  PROTOCOL_VERSION,
  TAKEOVER_MESSAGE,
  decodeBinaryFrame,
  encodeWriteFrame,
  parseServerMessage,
  type BusyInfo,
  type RequestBody,
  type ServerEvent,
} from "./wire";

/** The part of the browser `WebSocket` that the transport uses; tests supply a fake. */
export interface SocketLike {
  binaryType: string;
  send(data: string | Uint8Array): void;
  close(): void;
  onopen: (() => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: (() => void) | null;
  onerror: (() => void) | null;
}

export type SocketFactory = (url: string) => SocketLike;

export interface WebSocketTransportOptions {
  /**
   * Asked when another client already uses the server's Bluetooth. Resolve true to take it
   * over (the other client is dropped first). `signal` aborts when the question is moot,
   * e.g. the server gave up waiting. Without this option the transport never takes over.
   */
  confirmTakeover?: (info: BusyInfo, signal: AbortSignal) => Promise<boolean>;
  /** Called once when another client took the device from this one. */
  onReplaced?: (by: string) => void;
  createSocket?: SocketFactory;
  /** How long the server may take to answer the connection with `hello` or `busy`. */
  handshakeTimeoutMs?: number;
}

interface Pending {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
}

const DEFAULT_HANDSHAKE_TIMEOUT_MS = 5000;

/**
 * `Transport` for a BLE device attached to a `bleterm-server`. The socket opens on first use
 * and again on the next call after it was lost. A lost socket rejects the calls in flight and
 * reports the current link as disconnected, as if the Bluetooth link had dropped; the server
 * does the same on its side when the socket closes.
 *
 * The server admits one client at a time. A client that arrives while another is connected
 * is asked to confirm (`confirmTakeover`) before the server drops the other one. A client
 * that lost the device that way stays unusable until the page is reloaded, so that two
 * open pages cannot keep taking it from each other.
 */
export class WebSocketTransport implements Transport {
  private socket: SocketLike | null = null;
  private opening: Promise<SocketLike> | null = null;
  private replacedBy: string | null = null;
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private linkId: string | null = null;
  private readonly deviceListeners = new Set<(device: DeviceSeen) => void>();
  private readonly dataListeners = new Set<(bytes: Uint8Array) => void>();
  private readonly disconnectedListeners = new Set<(id: string) => void>();
  private readonly createSocket: SocketFactory;
  private readonly handshakeTimeoutMs: number;

  constructor(
    private readonly url: string,
    private readonly options: WebSocketTransportOptions = {},
  ) {
    this.createSocket = options.createSocket ?? ((u) => new WebSocket(u) as unknown as SocketLike);
    this.handshakeTimeoutMs = options.handshakeTimeoutMs ?? DEFAULT_HANDSHAKE_TIMEOUT_MS;
  }

  startScan(): Promise<void> {
    return this.call({ method: "startScan" }).then(() => undefined);
  }

  stopScan(): Promise<void> {
    return this.call({ method: "stopScan" }).then(() => undefined);
  }

  async connect(id: string): Promise<LinkInfo> {
    const link = (await this.call({ method: "connect", params: { id } })) as LinkInfo;
    this.linkId = link?.id ?? id;
    return link;
  }

  async disconnect(): Promise<void> {
    await this.call({ method: "disconnect" });
    this.linkId = null;
  }

  async write(bytes: Uint8Array, options: WriteOptions = {}): Promise<WriteReport> {
    const socket = await this.open();
    const requestId = this.nextId++;
    const frame = encodeWriteFrame({
      requestId,
      chunkSize: options.chunkSize ?? 0,
      chunkDelayMs: options.chunkDelayMs ?? DELAY_DEFAULT,
      bytes,
    });
    return this.track(requestId, () => socket.send(frame)) as Promise<WriteReport>;
  }

  onDevice(cb: (device: DeviceSeen) => void): Promise<Unlisten> {
    return subscribe(this.deviceListeners, cb);
  }

  onData(cb: (bytes: Uint8Array) => void): Promise<Unlisten> {
    return subscribe(this.dataListeners, cb);
  }

  onDisconnected(cb: (id: string) => void): Promise<Unlisten> {
    return subscribe(this.disconnectedListeners, cb);
  }

  /** Closes the socket; calls in flight fail and the link counts as dropped. */
  close(): void {
    this.socket?.close();
  }

  private async call(request: RequestBody): Promise<unknown> {
    const socket = await this.open();
    const id = this.nextId++;
    return this.track(id, () => socket.send(JSON.stringify({ ...request, id })));
  }

  private track(id: number, send: () => void): Promise<unknown> {
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      try {
        send();
      } catch (e) {
        this.pending.delete(id);
        reject(e instanceof Error ? e : new Error(String(e)));
      }
    });
  }

  /** Resolves with a socket the server has admitted (it sent `hello`). */
  private open(): Promise<SocketLike> {
    if (this.replacedBy !== null) {
      return Promise.reject(
        new Error(`Another client (${this.replacedBy}) took over the device; reload the page to use it again`),
      );
    }
    if (this.socket) return Promise.resolve(this.socket);
    if (this.opening) return this.opening;
    this.opening = new Promise<SocketLike>((resolve, reject) => {
      const socket = this.createSocket(this.url);
      socket.binaryType = "arraybuffer";
      const question = new AbortController();
      let admitted = false;
      let asked = false;
      let timer: ReturnType<typeof setTimeout> | undefined;

      const fail = (error: Error) => {
        clearTimeout(timer);
        question.abort();
        this.opening = null;
        reject(error);
        socket.close();
      };

      timer = setTimeout(
        () => fail(new Error(`The server at ${this.url} did not answer; is it a bleterm server?`)),
        this.handshakeTimeoutMs,
      );

      socket.onopen = () => undefined; // the server speaks first: `hello` or `busy`
      socket.onerror = () => undefined; // `onclose` always follows
      socket.onmessage = (event) => {
        if (admitted) return this.handleMessage(event.data);
        if (typeof event.data !== "string") return;
        const message = parseServerMessage(event.data);
        if (!message || !("event" in message)) return;
        if (message.event === "hello") {
          if (message.data.protocol !== PROTOCOL_VERSION) {
            fail(
              new Error(
                `The server speaks protocol version ${message.data.protocol}, this page expects ${PROTOCOL_VERSION}`,
              ),
            );
            return;
          }
          clearTimeout(timer);
          admitted = true;
          this.opening = null;
          this.socket = socket;
          resolve(socket);
        } else if (message.event === "busy" && !asked) {
          asked = true;
          clearTimeout(timer); // the user may take a while to answer
          void this.askTakeover(socket, message.data, question.signal, fail);
        }
      };
      socket.onclose = () => {
        question.abort();
        this.handleClose(socket);
        if (!admitted) {
          clearTimeout(timer);
          this.opening = null;
          reject(
            new Error(
              asked
                ? "The server closed the connection before the takeover was confirmed"
                : `Cannot reach the bleterm server at ${this.url}`,
            ),
          );
        }
      };
    });
    return this.opening;
  }

  private async askTakeover(
    socket: SocketLike,
    info: BusyInfo,
    signal: AbortSignal,
    fail: (error: Error) => void,
  ) {
    let confirmed = false;
    try {
      confirmed = (await this.options.confirmTakeover?.(info, signal)) ?? false;
    } catch {
      confirmed = false;
    }
    if (signal.aborted) return; // the socket closed meanwhile; `onclose` reports it
    if (confirmed) socket.send(TAKEOVER_MESSAGE);
    else fail(new Error(`The device is in use by another client (${info.peer}); not taken over`));
  }

  private handleMessage(data: unknown) {
    if (typeof data === "string") {
      const message = parseServerMessage(data);
      if (!message) return;
      if ("event" in message) {
        this.handleEvent(message);
      } else {
        const pending = this.pending.get(message.id);
        if (!pending) return;
        this.pending.delete(message.id);
        if (message.ok) pending.resolve(message.result ?? null);
        else pending.reject(new Error(message.error));
      }
    } else if (data instanceof ArrayBuffer || data instanceof Uint8Array) {
      try {
        const frame = decodeBinaryFrame(data);
        if (frame.kind === "data") for (const cb of [...this.dataListeners]) cb(frame.bytes);
      } catch {
        // Ignore frames this client does not understand.
      }
    }
  }

  private handleEvent(message: ServerEvent) {
    switch (message.event) {
      case "replaced":
        this.replacedBy = message.data.by;
        this.options.onReplaced?.(message.data.by);
        break;
      case "device":
        for (const cb of [...this.deviceListeners]) cb(message.data);
        break;
      case "disconnected":
        if (this.linkId === message.data.id) this.linkId = null;
        for (const cb of [...this.disconnectedListeners]) cb(message.data.id);
        break;
      default:
        break; // `hello` and `busy` only matter during the handshake
    }
  }

  private handleClose(socket: SocketLike) {
    if (this.socket === socket) this.socket = null;
    const error = new Error("Connection to the bleterm server lost");
    for (const pending of this.pending.values()) pending.reject(error);
    this.pending.clear();
    const id = this.linkId;
    this.linkId = null;
    if (id !== null) for (const cb of [...this.disconnectedListeners]) cb(id);
  }
}

function subscribe<T>(set: Set<T>, cb: T): Promise<Unlisten> {
  set.add(cb);
  return Promise.resolve(() => void set.delete(cb));
}

/**
 * Address of the server: `?server=` (a full `ws(s)://` URL) wins, then the build-time
 * `VITE_BLETERM_SERVER`, then `/ws` on the page's own origin.
 */
export function resolveServerUrl(
  page: { protocol: string; host: string; search: string },
  envServer?: string,
): string {
  const requested = new URLSearchParams(page.search).get("server") || envServer;
  if (requested) return requested;
  return `${page.protocol === "https:" ? "wss" : "ws"}://${page.host}${DEFAULT_WS_PATH}`;
}
