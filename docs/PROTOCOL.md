# bleterm — Web wire protocol

Between the browser (`WebSocketTransport`, `src/core/transport/webSocket.ts`) and
`bleterm-server`. Version **1**. Types and codecs are in `src/core/transport/wire.ts`.
The messages mirror the `Transport` interface; the Tauri commands and events of the
desktop build have the same shape. Rationale: [D-026](DECISIONS.md).

Authentication: when the server has credentials configured, every HTTP request, including
the WebSocket upgrade, needs an `Authorization: Basic` header or is answered with 401 and
`WWW-Authenticate: Basic realm="bleterm"`. Browsers send the credentials they cached for the
page on the upgrade as well. The protocol itself does not change. See [D-029](DECISIONS.md).

Endpoint: `/ws` on the server (the page's own origin by default). The server lets one client
at a time use its Bluetooth adapter (the *owner*) and drops the BLE link when the owner's
socket closes. Browsers' `Origin` header must be the server's own origin or one listed with
`--allow-origin`; otherwise the upgrade is refused with 403.

## Admission

The server speaks first, and nothing else is accepted until the client is admitted:

```mermaid
sequenceDiagram
    participant A as Owner (client A)
    participant S as Server
    participant B as New client (B)
    B->>S: open /ws
    alt device free
        S-->>B: hello
    else A is connected
        S-->>B: busy {peer, since}
        Note over B: the user is asked; B sends nothing until they answer
        alt user declines
            B->>S: close
        else user confirms
            B->>S: takeover
            S-->>A: replaced {by}
            S-->>A: close 4001
            Note over S: A's work stopped, BLE disconnected and scan stopped
            S-->>B: hello
        end
    end
```

- `busy` carries the owner's address (`peer`, the first `X-Forwarded-For` entry behind a
  reverse proxy, for display only) and the time it connected (`since`, Unix ms).
- Several clients may wait at once; whoever confirms last takes the device from whoever
  confirmed before. The question they were shown may then be out of date, which is accepted.
- `takeover` from a client that is not waiting, and any request from a waiting client, is
  ignored.
- A waiting client that does not confirm within 60 s is closed with code 4003.
- The server pings every client every 10 s and closes one that sent nothing (not even a
  pong) for 30 s with code 4002, so a vanished client (sleep, lost network) cannot keep the
  device. Browsers answer pings by themselves.
- A client that receives `replaced` must not reconnect by itself: it would take the device
  back from the client that just took it. `WebSocketTransport` refuses all calls after
  `replaced` until the page is reloaded.

## Text frames (JSON)

Server → client, on admission (see above):

    {"event":"hello","data":{"protocol":1,"server":"bleterm-server 0.1.0"}}

The client closes the socket if `protocol` differs from its own, and gives up if neither
`hello` nor `busy` arrives within 5 s.

Client → server, after `busy`: `{"method":"takeover"}` (no `id`, no reply; `hello` follows).

Client → server requests, each with a client-chosen integer `id`:

| `method` | `params` | Success `result` |
|---|---|---|
| `startScan` | — | `null` |
| `stopScan` | — | `null` |
| `connect` | `{"id": "<BLE identifier>"}` | `LinkInfo` (as in `src/core/transport/types.ts`) |
| `disconnect` | — | `null` |

Example: `{"id":2,"method":"connect","params":{"id":"AA:BB:CC:DD:EE:FF"}}`.

Server → client replies, by `id`:

    {"id":2,"ok":true,"result":{...}}
    {"id":2,"ok":false,"error":"Bluetooth is off"}

Server → client events:

| `event` | `data` |
|---|---|
| `busy` | `{"peer": "<address>", "since": <unix ms>}`, instead of `hello`, see above |
| `replaced` | `{"by": "<address>"}`, to the owner that lost the device, just before close code 4001 |
| `device` | `DeviceSeen`: `{"id","name","rssi","dashioService"}`, while scanning |
| `disconnected` | `{"id": "<BLE identifier>"}`, when the link drops |

Unknown events and malformed frames are ignored.

## Binary frames

Integers are big-endian. The first byte is the kind.

**`0x01` write** (client → server): `[0x01][requestId u32][chunkSize u32][chunkDelayMs u32][bytes…]`

- `requestId` is an `id` from the same sequence as the JSON requests; the reply is a JSON
  response with that `id` and `result` a `WriteReport`
  (`{"bytes","chunks","chunkSize","elapsedMs"}`).
- `chunkSize` 0: the link's maximum write size. `chunkDelayMs` `0xFFFFFFFF`: the bridge
  default (0 is a real delay of zero).
- The server splits and paces the bytes as the desktop bridge does (D-005) and does not
  interleave the chunks of two writes.

**`0x02` data** (server → client): `[0x02][bytes…]`. One BLE notification per frame, in order.

## Failure behaviour

- If the socket closes, the client rejects the calls in flight and reports the current link
  as disconnected; the next call opens a new socket.
- The server, on socket close, disconnects BLE and stops scanning, and discards BLE events
  produced for the previous owner so the next owner never sees them.

Close codes: 4001 replaced by another client, 4002 silent for too long, 4003 takeover not
confirmed in time, 1001 server stopping.
