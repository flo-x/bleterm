# bleterm — Decision log

Low-level decisions made during the build, newest last. Each entry records the context,
the decision and its consequences, so it is clear later why the code looks the way it
does. High-level design lives in [DESIGN.md](DESIGN.md).

Status values: **accepted**, **provisional** (to be confirmed by testing), **superseded** (written as
"superseded by D-xxx", or "partly superseded by D-xxx" when only a part was replaced), **merged** into another entry.
The specifications themselves are in [FILETRANSFER.md](FILETRANSFER.md), [UPLOAD_UI.md](UPLOAD_UI.md),
[PROTOCOL.md](PROTOCOL.md) and [DESIGN.md](DESIGN.md); an entry here keeps the reason.

---

## Index by theme

The entries below are in the order they were written; numbers never change.

**Foundations and the BLE link**

| | Decision | Status |
|---|---|---|
| [D-001](#d-001) | Tauri 2 with a Vue 3 + TypeScript front end | accepted |
| [D-002](#d-002) | Rust layer is a byte pipe; protocol logic is in TypeScript | accepted |
| [D-003](#d-003) | DashIO service and characteristic UUIDs are built in | accepted |
| [D-004](#d-004) | Scan without a service filter, match by name or service | accepted |
| [D-005](#d-005) | Writes use write-without-response, chunked and paced by the app | accepted (updated 2026-11-13 after measurement) |
| [D-006](#d-006) | UTF-8 decoding happens after line reassembly | accepted |
| [D-007](#d-007) | Field sanitising replaces `\t`, `\r` and `\n` with spaces | accepted |
| [D-008](#d-008) | Event log: both short and long formats are decoded | accepted |
| [D-009](#d-009) | The test bench lives in the real repository | accepted |
| [D-010](#d-010) | macOS Bluetooth permission via `src-tauri/Info.plist` | accepted |

**Session, command line and terminal**

| | Decision | Status |
|---|---|---|
| [D-011](#d-011) | Learning command lists: every step is a real selection change | accepted (confirmed on device) |
| [D-012](#d-012) | Session generations guard against acting on the wrong link | accepted |
| [D-013](#d-013) | Handshake and reconnection timing | accepted |
| [D-014](#d-014) | Input syntax and app commands | accepted |
| [D-015](#d-015) | Simulated device in the core | accepted |
| [D-016](#d-016) | Choosing the transport at startup | accepted |
| [D-017](#d-017) | Colour rendering | accepted |
| [D-018](#d-018) | Terminal behaviour | accepted |
| [D-019](#d-019) | Output control is `CMDRES` | accepted |
| [D-020](#d-020) | `/info` and connection statistics | accepted |
| [D-021](#d-021) | Pauses between the command messages | accepted |
| [D-022](#d-022) | Firmware capabilities and `CMDLN` | accepted |
| [D-023](#d-023) | `/send`: custom messages from space-separated input | accepted; partly superseded by D-036 (no field-count checks) |
| [D-024](#d-024) | Automatic scans | accepted |
| [D-030](#d-030) | Last device in browser storage; `/log` dropped | accepted |
| [D-031](#d-031) | Input history saved in browser storage, 2000 lines | accepted |
| [D-032](#d-032) | `/history list` and `/history clear` | accepted |
| [D-036](#d-036) | `/send` no longer checks the number of fields | accepted |
| [D-039](#d-039) | `/raw` is remembered, and Enter connects to the last device | accepted |
| [D-057](#d-057) | Sending a command scrolls the output to the bottom | accepted (adds to D-018) |
| [D-058](#d-058) | Messages nothing interprets are kept per control ID and shown in the Messages tab | accepted |
| [D-059](#d-059) | A scan runs until the user connects to a device | accepted; supersedes the 10 s of D-014 and D-024 |

**Web build and server**

| | Decision | Status |
|---|---|---|
| [D-025](#d-025) | Web build: one codebase, a build target, and a server-side Bluetooth bridge | accepted |
| [D-026](#d-026) | Wire protocol of the web build | accepted |
| [D-027](#d-027) | One client owns the device; takeover needs confirmation | accepted |
| [D-028](#d-028) | Cargo workspace with a shared BLE crate; the server | accepted |
| [D-029](#d-029) | HTTP Basic authentication in the server | accepted |

**File transfer: protocol and uploader**

| | Decision | Status |
|---|---|---|
| [D-033](#d-033) | File upload over the device's receive protocol | accepted |
| [D-035](#d-035) | `/raw on` and file transfers | accepted |
| [D-037](#d-037) | The status query `CMDSFQ` has no argument | accepted |
| [D-048](#d-048) | A write that never finishes must not block the queue | accepted |
| [D-049](#d-049) | Always answer a block request; abort on a loop or on 30 s of silence | accepted |
| [D-050](#d-050) | Slow writes are reported on screen | accepted |
| [D-051](#d-051) | Local btleplug patch for write-without-response stalls on macOS | accepted |
| [D-052](#d-052) | Stale messages are withdrawn from the write queue | accepted |
| [D-053](#d-053) | Resent bytes, speed, time remaining, and the time and speed of past uploads | accepted |
| [D-054](#d-054) | Compression of uploads with tamp | accepted |
| [D-055](#d-055) | The `fileCompression` capability decides what uploads offer | accepted |

**Upload screens, layout and firmware**

| | Decision | Status |
|---|---|---|
| [D-034](#d-034) | Tabs, one shared session, and the browser's file picker | accepted; partly superseded by D-038 (the file picker) |
| [D-038](#d-038) | Real file access, and "Send again" for past uploads | accepted |
| [D-040](#d-040) | "Send again" is an item of an Actions menu | accepted |
| [D-041](#d-041) | The Layout tab reuses the uploader | accepted |
| [D-042](#d-042) | A reminder to run `dashio layout <version>` after a layout upload | accepted |
| [D-043](#d-043) | The layout version is a non-negative integer, converted when it is used | accepted (merges the former D-043 and D-044) |
| [D-044](#d-044) | The layout version is converted to an integer | merged into D-043 |
| [D-045](#d-045) | The layout is cleaned and checked as base-64 before it is sent | accepted |
| [D-046](#d-046) | Firmware upload is a tab of its own, sending as `:OTA` | accepted |
| [D-047](#d-047) | The firmware image is checked as an ESP32 application image, and a bad one blocks Send | accepted |

**Release**

| | Decision | Status |
|---|---|---|
| [D-056](#d-056) | Release builds on GitHub Actions, unsigned | accepted |

---

<a id="d-001"></a>
### D-001 · Tauri 2 with a Vue 3 + TypeScript front end
2026-11-09 · accepted

Context: cross-platform desktop window, preference for TypeScript/Vue, BLE needed on
three OSes. Electron's BLE options (Web Bluetooth, noble) are weak on Linux or require
native module rebuilds.
Decision: Tauri 2; BLE through the Rust crate `btleplug` (0.13), which wraps CoreBluetooth,
WinRT and BlueZ.
Consequences: ~10 MB bundles, small amount of Rust. Switching to Electron later would
only require reimplementing the `Transport` interface.

<a id="d-002"></a>
### D-002 · Rust layer is a byte pipe; protocol logic is in TypeScript
2026-11-09 · accepted

Decision: the Rust bridge exposes only scan / connect / disconnect / write and emits
device, data and disconnect events. Message framing, parsing and the session state
machine live in `src/core` and are unit-tested with Vitest.
Consequences: most code stays in the preferred language and is testable without hardware.

<a id="d-003"></a>
### D-003 · DashIO service and characteristic UUIDs are built in
2026-11-09 · accepted

Context: the DashIO Arduino library (ESP32, Nano 33 BLE, SAMD/NINA) uses service
`4fafc201-1fb5-459e-8fcc-c5c9c331914b` and one characteristic
`beb5483e-36e1-4688-b7f5-ea07361b26a8` with *notify* and *write without response*.
Decision: the bridge looks for that service; it prefers that characteristic but accepts
any notify / write characteristic in the service (the spec allows separate ones).

<a id="d-004"></a>
### D-004 · Scan without a service filter, match by name or service
2026-11-09 · accepted

Context: some DashIO boards (e.g. Bluno, Bluefruit) may not advertise the service UUID.
Decision: scan unfiltered; report devices whose name starts with `DashIO` or that
advertise the DashIO service.

<a id="d-005"></a>
### D-005 · Writes use write-without-response, chunked and paced by the app
2026-11-09 · accepted (updated 2026-11-13 after measurement)

Context: the firmware characteristic only supports write without response, so there is
no application-level acknowledgement. btleplug (macOS) already waits for CoreBluetooth's
`canSendWriteWithoutResponse`, which prevents link-level drops, but the ESP32 firmware
keeps incoming data in a 512-byte ring buffer drained once per `loop()`; a ~1050-byte
`CMDARG` message can overflow it if sent back-to-back.
Decision: `ble_write` splits data at `MTU − 3` (or a smaller requested size) and sleeps a
configurable delay between chunks. A mutex serialises whole writes so messages never
interleave.
Measurement (macOS, ESP32 with the DashIO library): negotiated MTU 253, so chunks of
250 B; a 1024-byte UTF-8 `CMDARG` arrived intact with delays down to 2 ms.
Final values: chunk size is always taken from the MTU negotiated on each connection
(other devices may differ); default delay `DEFAULT_CHUNK_DELAY_MS` = 10 ms, a margin over
the measured 2 ms that costs ~40 ms for a maximum-size argument (5 chunks).

<a id="d-006"></a>
### D-006 · UTF-8 decoding happens after line reassembly
2026-11-09 · accepted

Context: the firmware splits notifications at byte offsets, which can cut a multi-byte
character in two.
Decision: `LineFramer` buffers raw bytes and decodes each complete line with a
non-fatal `TextDecoder` (invalid bytes become U+FFFD). A partial line above 64 KiB is
dropped and reported.

<a id="d-007"></a>
### D-007 · Field sanitising replaces `\t`, `\r` and `\n` with spaces
2026-11-09 · accepted

Decision: every outgoing field is sanitised; the 1024-byte argument limit is checked on
the UTF-8 encoding of the sanitised value. `\r` is treated like `\n` because it would
otherwise reach the device as a stray control character.

<a id="d-008"></a>
### D-008 · Event log: both short and long formats are decoded
2026-11-09 · accepted

Decision: `LOG` messages whose third data field starts with `{` are treated as the long
format (dashboard ID followed by JSON events with `color` and `lines`); otherwise the
short format (time, colour, lines...). Timestamps are ignored.

<a id="d-009"></a>
### D-009 · The test bench lives in the real repository
2026-11-09 · accepted

Decision: instead of a separate throwaway project, the test build is the real Tauri app
with a temporary UI (`src/spike/BleTestBench.vue`). The Rust bridge and the protocol
core are kept; only the test bench UI is replaced later.

<a id="d-010"></a>
### D-010 · macOS Bluetooth permission via `src-tauri/Info.plist`
2026-11-09 · accepted

Decision: `NSBluetoothAlwaysUsageDescription` is declared in `src-tauri/Info.plist`,
which the Tauri bundler merges into the app bundle. Testing on macOS uses the bundled
`.app` so the permission prompt is attributed to bleterm rather than to the terminal.

<a id="d-011"></a>
### D-011 · Learning command lists: every step is a real selection change
2026-11-13 · accepted (confirmed on device)

Context: in the first test build, "Learn all lists" stopped with a 3 s timeout, while
changing the service by hand worked. The firmware sends a `CMDCMD` list only when the
`CMDSVC` selection changes. The first version could select the service that was already
selected (when `STATUS` had not given its list, e.g. because `CMDCMD` arrived before
`CMDSVC`), got no reply, and aborted the whole loop on that single timeout. It also took
the next `CMDCMD` list for whichever service it was waiting on, even a stale one.
Decision: the logic moved to `src/core/session/vocabulary.ts` (unit-tested against a
simulated device that only replies to changes):
- learning visits services starting after the current one and ends on the current one;
  cached services are skipped; the original selection is always restored;
- a timeout skips that service, reports it and continues;
- a `CMDCMD` list is stored under the service selected at the time it arrives, and waits
  are keyed by service, so a stale list cannot complete the wrong wait;
- a `CMDCMD` list received before the service selection is known is kept and assigned
  as soon as `CMDSVC` arrives;
- selecting a service only sends `SLCTR CMDSVC` when it differs from the device's current
  selection, except when running a command, where all four messages are always sent.

<a id="d-012"></a>
### D-012 · Session generations guard against acting on the wrong link
2026-11-13 · accepted

Context: a command can be in flight (e.g. waiting for a command list) when the link drops
and is re-established; continuing it would execute a command on the new link that the
user saw fail.
Decision: every connection attempt, link loss and explicit disconnect increments a
generation counter. Each operation captures the generation when it starts, and every send
checks it, so stale operations fail instead of writing to a newer link. Reconnection loops
are cancelled the same way with their own token. All device operations (run, refresh) go
through a single queue, so their messages never interleave.

<a id="d-013"></a>
### D-013 · Handshake and reconnection timing
2026-11-13 · accepted

Decision: `WHO` 5 s; `CONNECT` 30 s, because a device with a passkey starts pairing on
`CONNECT` and replies only after bonding, and the user needs time to type the passkey;
`STATUS` service list 5 s, then up to 0.5 s for the current service's command list so it
cannot be mistaken for the reply to the first learning step; 3 s per command list.
Reconnection scans until the same BLE identifier advertises, then repeats the full
handshake, retrying every second for up to 15 s. A device that answers `WHO` with a
different `Device_ID` is rejected. Only a connection that reached `ready` is reconnected
automatically; a failed first connection just returns to idle. All values are
`SessionOptions` and can be changed.

<a id="d-014"></a>
### D-014 · Input syntax and app commands
2026-11-13 · accepted

Decision: a line starting with `/` is an app command (case-insensitive name,
whitespace-separated arguments). Otherwise the first two words are service and command,
and the argument is the rest of the line after the whitespace following the command,
kept verbatim including inner and trailing spaces. `/scan` scans (for 10 s then; until a connection is made since D-059) and numbers
devices in discovery order; `/connect` without a number connects to the only device found.
Validation (unknown service, unknown command, argument size) happens before anything is
sent. `/log` was planned here and later dropped (D-030).

<a id="d-015"></a>
### D-015 · Simulated device in the core
2026-11-13 · accepted

Decision: `SimulatedTransport` implements `Transport` as an in-memory DashIO device that
mimics the Arduino firmware: command lists only on selection change, notifications split
at MTU − 3 (23 by default, to exercise reassembly), `goOutOfRange()` / `comeBackInRange()`
for link loss, and an `ignore` list of message types to simulate silent firmware or
pairing that never completes. It backs the session and controller tests and will provide a
simulator mode for UI development.

<a id="d-016"></a>
### D-016 · Choosing the transport at startup
2026-11-13 · accepted

Decision: inside Tauri the app uses Bluetooth; in a plain browser (`npm run dev`, then
open `http://localhost:1420`) it uses the simulator, since there is no Bluetooth bridge.
`?mode=sim` or `VITE_BLETERM_MODE=sim` forces the simulator inside Tauri too, and
`mode=bench` opens the BLE test bench, which is kept for low-level checks. The terminal
shows a "simulator" badge so the two modes cannot be confused.

<a id="d-017"></a>
### D-017 · Colour rendering
2026-11-13 · accepted

Decision: hex codes (`#RGB`, `#RRGGBB`) are used exactly as sent. Names are matched
case-insensitively against a small palette of shades chosen for the dark background
(pure CSS `blue`, `navy` or `maroon` are hard to read on it); other valid CSS names are
passed through. `black`, the DashIO default, and unknown values use the default text
colour, since black text would be invisible.

<a id="d-018"></a>
### D-018 · Terminal behaviour
2026-11-13 · accepted

Decision: the input line is a plain text field; Enter submits without waiting for the
previous command, so typing is never blocked. Tab completion applies only with the caret
at the end of the line. History is kept in memory (500 entries, no consecutive
duplicates; 2000 entries and saved across runs, see D-031). The output keeps the last 10,000 lines and
follows new output only while scrolled to the bottom, so reading earlier output is not
interrupted (except when the user sends a line, D-057). Clicking the output focuses the prompt unless text is being selected.
`/quit` closes the window (`core:window:allow-close` capability); in a browser it prints
a hint instead.

<a id="d-019"></a>
### D-019 · Output control is `CMDRES`
2026-11-13 · accepted

Context: the original spec named the output control `CMDEVT`, but the firmware sends its
output as `LOG CMDRES`, so nothing was printed. A real reply is short-format, with an
empty time field and a trailing tab after the last line:
`\t<Device_ID>\tLOG\tCMDRES\t\twhite\t> system status \t...\t`.
Decision: print lines from `CMDRES` and also accept `CMDEVT`, which costs nothing. Drop
the empty field produced by a trailing tab; keep leading spaces in lines, since the
firmware uses them for indentation.

<a id="d-020"></a>
### D-020 · `/info` and connection statistics
2026-11-14 · accepted

Decision: the session keeps counters per connection (messages and bytes sent and
received, notification count and largest notification, time since `ready`, number of
automatic reconnections). They reset on `/connect` and survive automatic reconnections.
`/info` prints them with the link details from the bridge (BLE identifier, MTU, max write,
write type, characteristic UUIDs and properties), the RSSI from the scan, and the `WHO`
reply. The largest notification is the practical way to see what packet size the device
really uses, since only the write direction's MTU is visible to the app.

<a id="d-021"></a>
### D-021 · Pauses between the command messages
2026-11-14 · accepted

Decision: when running a command, wait 20 ms after `CMDSVC` and after `CMDCMD`, and 40 ms
after `CMDARG`, before `CMDRUN` (requested, to give the firmware time to process each
message before the next). When `CMDSVC` changes the service, the first pause starts after
the device's command list arrives. The values are `SessionOptions` (`commandGapMs`,
`runGapMs`), separate from the pause between chunks of one message (D-005).

<a id="d-022"></a>
### D-022 · Firmware capabilities and `CMDLN`
2026-11-18 · accepted

Context: newer firmware reports `TEXT FW_CAP {"fw_ver": "...", "hasSetLayout": 1}` and
accepts a whole command line in one message, as the value of the text control `CMDLN`.
Decision: `FW_CAP` is accepted whenever it arrives; the latest valid value wins and is
cleared on every (re)connection, so a reconnect to older firmware falls back cleanly. A
value that is not a JSON object is reported and ignored. `fw_ver` counts as present when
it is neither missing nor `null`; `hasSetLayout` is true for `1` or `true`. With `fw_ver`
present, a command is sent as `\t<Device_ID>\tTEXT\tCMDLN\t<service> <command>[ <argument>]`
(no trailing space when the argument is empty; tabs and newlines in the argument replaced
with spaces). The command-list learning is kept for validation and tab completion, and
the D-021 pauses do not apply to the single message.

<a id="d-023"></a>
### D-023 · `/send`: custom messages from space-separated input
2026-11-18 · accepted; partly superseded by D-036 (no field-count checks)

Decision: `/send <TYPE> [controlId] [data...]` builds one DashIO message. Tabs are the
protocol's delimiter and are forbidden inside fields, so the user types spaces and the
app inserts the tabs. Because spaces can also occur inside a value, a field containing
spaces is written in double quotes (`\"` and `\\` escape; a quote inside an unquoted word
is an error). The type must be in a table of known types with the number of data fields
each takes (my reading of the protocol and library, in `src/core/cli/send.ts`; extend it
when needed). The `Device_ID` is added automatically (not for `WHO`). Handshake types
are allowed (requested), but a connection is required. Size limit 1100 bytes, a little
above the 1024-byte argument limit. The message is queued with other device operations
and sent with the usual chunk pacing; `/raw on` shows it.

<a id="d-024"></a>
### D-024 · Automatic scans
2026-11-19 · accepted

Decision: the terminal controller starts the same scan as `/scan` (10 s at the time; D-059 removed the time limit) at startup, after
`/disconnect`, and when an automatic reconnection gives up (the transition from
`reconnecting` to `idle` not caused by `/disconnect`; it runs after the "Could not
reconnect" notice so the messages stay in order). Scan failures, such as Bluetooth being
off, are printed as errors rather than thrown. Not done after a failed first connection,
which was not requested and leaves the scan list in view.

<a id="d-025"></a>
### D-025 · Web build: one codebase, a build target, and a server-side Bluetooth bridge
2026-11-19 · accepted

Context: bleterm should also run on a Linux box with a Bluetooth adapter and be used from
Chrome. Chrome only displays the UI; the radio belongs to a process on the box.
Decision: the same `src/` builds for two targets, chosen at build time by
`VITE_BLETERM_TARGET` (`desktop`, the default, or `web`; `.env.web` sets it, used by
`npm run dev:web` and `npm run build:web`, which writes `dist-web/`). The session and CLI
stay in the browser; only the `Transport` differs (option A of the plan): the web build
uses `WebSocketTransport`, which relays the `Transport` calls and events to
`bleterm-server`. Everything that differs per target sits in `src/platform/`: `Host`
(whether `/quit` can close the app), the transport factory, and `desktop.ts`, the only
module importing Tauri APIs besides the transport. It is loaded with a dynamic import
behind the build-time constant, so the web bundle contains no Tauri code (checked on the
built output). `?mode=sim` still works in both targets. The BLE test bench now receives
its transport instead of creating one.
Consequences: the session lives in the browser tab, so closing the tab drops the BLE link
(the server does the same when the socket closes). One client owns the device at a time,
enforced by the server (D-027). Persistence of the last device is in D-030.

<a id="d-026"></a>
### D-026 · Wire protocol of the web build
2026-11-19 · accepted

Decision: a WebSocket, at `/ws` of the page's own origin by default (`?server=` or
`VITE_BLETERM_SERVER` override it). JSON text frames carry requests (`startScan`,
`stopScan`, `connect`, `disconnect`), their replies by `id`, and events (`hello`, `device`,
`disconnected`). BLE bytes use binary frames: a `write` request (client to server, with
chunk size and delay in a fixed header) and `data` (server to client). Full description
in [PROTOCOL.md](PROTOCOL.md); code in `src/core/transport/wire.ts`. The server sends
`hello` with a protocol version once it admits the client (or `busy`, D-027), and the client
closes on a mismatch. A lost socket fails
the calls in flight and counts as a dropped link, like a BLE drop; the next call opens a
new socket. The shape mirrors the Tauri commands, so the server can wrap the same BLE code.

<a id="d-027"></a>
### D-027 · One client owns the device; takeover needs confirmation
2026-11-19 · accepted

Context: a BLE device takes one connection, and the web build has no login yet, so the
server has to decide who may use the adapter when a second browser opens.
Decision: the first client to connect owns it. A later client gets `busy` (owner's address
and connect time) instead of `hello`, can send nothing, and is asked in its terminal
("Take it over? (y/N)", the next typed line is the answer). On `takeover` the server tells
the owner (`replaced`, close code 4001), stops the owner's in-flight work, disconnects BLE
and stops scanning, and only then admits the new client. Declining closes the socket; the
next command asks again. A client that was replaced refuses all calls until the page is
reloaded, because its session would otherwise reconnect and take the device back, and two
open pages would fight over it. "Connected" is judged from the socket, made reliable by a
10 s ping and a 30 s silence limit (code 4002), since a client that vanished without
closing (laptop asleep) would otherwise block everyone. A waiting client is closed after
60 s (4003) and its question is withdrawn.
Consequences: the new owner never sees events of the old one: the bridge counts epochs and
the server drops events from before the last reset. When several clients wait, the last to
confirm wins, possibly over a client other than the one named in its question; accepted for
a single-user tool. Ownership logic is in `crates/server/src/hub.rs`, tested end to end in
`crates/server/tests/ownership.rs`.

<a id="d-028"></a>
### D-028 · Cargo workspace with a shared BLE crate; the server
2026-11-19 · accepted

Decision: the repository root is a Cargo workspace with `crates/ble` (`bleterm-ble`:
the btleplug bridge, no Tauri), `crates/server` (`bleterm-server`: axum) and `src-tauri`,
now a thin wrapper that forwards the bridge's events to the window. The bridge returns
events on a channel instead of calling Tauri, which is what lets both programs use it.
Build output moves from `src-tauri/target/` to the workspace's `target/`. The server serves
a directory (`--static`, default `dist-web`) rather than embedding the UI, and is built
from the same repository state as the page it serves, so the protocol version check in
`hello` is a safeguard against a stale deploy, not a negotiation.
Security defaults, since authentication is a later step: it binds to `127.0.0.1`; it
refuses WebSocket upgrades whose `Origin` is not its own or listed with `--allow-origin`
(any web page can otherwise open a socket to a local server and drive the device); it warns
when bound beyond localhost.
Consequences: on Linux, building needs `libdbus-1-dev` and `pkg-config` (btleplug's BlueZ
backend). Not yet tried on Linux hardware.

<a id="d-029"></a>
### D-029 · HTTP Basic authentication in the server
2026-11-19 · accepted

Context: TLS is expected to come from a reverse proxy (Apache httpd), but the server should
not depend on the proxy for access control, and the proxy may be on another machine.
Decision: one user and password, given as `--auth-user` and a password from `--auth-password`,
`BLETERM_AUTH_PASSWORD` or `--auth-password-file`. A middleware requires them on every request,
page and `/ws`, answering 401 with a `Basic` challenge; the browser prompts once and reuses
the credentials on the WebSocket handshake (checked in Chromium against the real server),
so the web UI needs no login code. Comparison is constant-time, user and password are both
always compared, a failure is answered after 0.3 s and logged with the address (not for a
request that carries no credentials, the normal first request of a browser). Credentials
must be non-empty and the user name has no `:`. Without credentials the server is open but
refuses to bind to a non-loopback address unless `--no-auth` says so; it fails at start on
inconsistent settings (user without password, two password sources, `--no-auth` together
with credentials).
Consequences: Basic sends the password with each request, so TLS is needed beyond
localhost; there is no lockout or rate limit beyond the delay, and no per-user identity (the
takeover question names the client's address only). A cross-origin development page
(`dev:web` with `?server=`) is not covered; develop against a local server without
authentication. The Apache recipe is in the README and has not been run against Apache here.

<a id="d-030"></a>
### D-030 · Last device in browser storage; `/log` dropped
2026-11-25 · accepted

Decision: `/log <file>` is removed from the design: a browser page cannot write files, and
a server-side log would have needed a restricted directory and its own access rules; the
terminal's own scrollback and the browser are enough. The last device (BLE identifier, name,
DashIO `Device_ID`) is kept in the browser's `localStorage` under `bleterm.lastDevice`
(`bleterm.lastDevice.sim` for the simulator, none for the test bench), for the web build and
the desktop app alike: the desktop webview has its own persistent storage on the machine whose
Bluetooth it uses, so one implementation serves both. Nothing is stored on the server. It is
saved whenever a connection becomes ready. At startup the controller scans and, when that
device is seen, asks "Connect?" (answered in the terminal like the takeover question), and
connects with the stored `Device_ID` as the expected one, so a different device at the same
address is refused. It never connects without the answer. A manual `/scan`, `/connect` or
`/disconnect` cancels the proposal; if the scan ends without the device, that was reported (no longer: the scan has no end, D-059).
Unreadable, corrupted or blocked storage means "nothing remembered".
Consequences: the web build remembers per browser, so another browser or a cleared profile
starts without a proposal; a different server never finds the remembered identifier (MAC
addresses on Linux are stable, so the same server does). The input history is kept as
well (D-031). Code: `src/core/persist/lastDevice.ts`, `TerminalController.startup()`.

<a id="d-031"></a>
### D-031 · Input history saved in browser storage, 2000 lines
2026-11-25 · accepted

Decision: the input history holds 2000 lines (was 500) and is kept in the browser's
`localStorage` under `bleterm.history`, as a JSON array, for the web build and the desktop app
alike and shared by the simulator and real sessions. It is loaded at startup (newest 2000) and
every accepted line (not blank, not a repeat of the previous one) is written. The write merges
the line into the list as currently stored instead of replacing it, so two open pages add to
one history rather than erasing each other's lines; each page walks the list it loaded plus
its own lines, so Up/Down never reshuffles under the user. Answers to yes/no questions are not
history. Missing, full, corrupted or malformed storage means an in-memory history for that
page; invalid entries in stored data are skipped.
Consequences: the history is stored in plain text in the browser profile, so anything typed
on a command line (a Wi-Fi password given as an argument, say) stays there until the browser
data is cleared; there is no command to clear it. Two pages can still end up with the same
line twice in a row after merging. About 200 KB at the limit is rewritten on each Enter,
which is negligible for typing. Code: `src/core/cli/history.ts`.

<a id="d-032"></a>
### D-032 · `/history list` and `/history clear`
2026-11-25 · accepted

Decision: `/history` (same as `/history list`) prints the last 20 lines of the input history,
numbered by their position in the whole history, as grey info lines; `/history list <n>` and
`/history list all` change the amount, and a note says how many older lines were not shown.
`/history clear` empties the history in memory and removes it from the browser storage, and
reports how many lines went. The `/history clear` line itself is typed before it runs, so it is
cleared with the rest. The command is the answer to D-031's privacy note: a line that held a
password can be removed, though only all-or-nothing. Tab completes `list` and `clear`. With no
history in the host the command says so. Code: `TerminalController.history()`,
`History.clear()`.
Consequences: other pages that are open keep the lines they had loaded in memory and write
their new lines to the storage again, so clearing in one page does not wipe another page's
Up-arrow list; reload it. There is no way to delete a single line.

<a id="d-033"></a>
### D-033 · File upload over the device's receive protocol
2026-11-26 · accepted

Context: the device can receive a file through `TEXT` messages with controls `CMDSFQ` (query and status),
`CMDSFS` (start), `CMDSFB` (block request and block) and, as agreed, `CMDSFA` (abort). The protocol and the
behaviour of the app are described in FILETRANSFER.md; this entry records the choices.
Decision: `FileUploader` (`src/core/transfer/uploader.ts`) is a stateless responder: it answers each block
request with the data at that offset, never decides the order itself, and never polls while requests keep
arriving. Progress is the highest requested offset over the size. Because messages can be lost in either
direction, a quiet timer (restarted by every request) climbs a ladder of queries and re-sends before failing;
an `ACTIVE` answer's `sizeReceived` is the offset the device needs, so the app sends that block at once (the
firmware accepts a block without a fresh request at the right offset). Before the first request the start is
repeated instead; cancel sends `CMDSFA` and repeats it if unconfirmed; after a link loss and reconnection the
start is repeated with the same token rather than querying. All timing is in `DEFAULT_UPLOAD_OPTIONS`
(`options.ts`); there is no run-time setting. `Session` gained a `text` event for incoming `TEXT` messages it
does not interpret, and `sendText()`; `/raw on` shows every transfer message, replacing only the data of blocks
sent to the device with `<data>`. A simulated receiving device (`simReceiver.ts`, in `SimulatedTransport`)
repeats requests like the firmware, checks the CRC and can lose messages from a seed, which the tests use to
prove recovery (every single-loss case, and 20% loss both ways over several seeds).
Consequences: one upload at a time; the file is held in memory (16 MiB cap); the app may send a duplicate block
after silence, harmless by the protocol. Unverified on hardware: see the end of FILETRANSFER.md.

<a id="d-034"></a>
### D-034 · Tabs, one shared session, and the browser's file picker
2026-11-26 · accepted; partly superseded by D-038 (the file picker)

Decision: the interface has two tabs, Terminal and Upload (`src/ui/MainView.vue`). The session is
created by `MainView` and shared; the terminal controller and the uploader are views of it. The
panels are hidden with `v-show`, not destroyed, so the terminal keeps its scrollback, its input and
the device output it receives while the Upload tab is shown (its scroll position is saved and
restored, since a hidden element loses it); the tab bar follows the WAI-ARIA tab pattern (arrow
keys, Home and End) and shows the upload percentage on the Upload tab. The file is chosen with a
plain `<input type="file">` in both builds: Chrome's dialog on the web, and in the desktop app the
web view's own (`NSOpenPanel` through wry 0.57.1 on macOS, WebView2's on Windows, GTK's through
WebKitGTK on Linux), so there is no Tauri dialog or filesystem plugin, no permission and no
per-target code. The file is read when Send is pressed, so its current contents go, and the input
is reset after every choice so the same file can be chosen again. The upload history (time, names,
size, status; never contents) is kept in browser storage like the input history (key
`bleterm.uploads`, 200 entries, merged on write; an entry left `sending` by a closed page shows as
`interrupted`), with a Clear button.
Consequences: the desktop file dialogs are the one thing not tested automatically: a manual check
per OS is listed in UPLOAD_UI.md. The macOS panel ignores the `accept` filter, which is
unused. `TerminalView` takes the session and an `active` flag instead of creating its own.

<a id="d-035"></a>
### D-035 · `/raw on` and file transfers
2026-11-26 · accepted

Decision: with `/raw on` the terminal shows every message of an upload, in both directions
(`CMDSFS`, `CMDSFQ` queries and statuses, the device's `CMDSFB` requests, `CMDSFA`), unchanged. The
only thing hidden is the data of a `CMDSFB` block sent by the app: the line is shown as
`tx ⇥ <id> ⇥ TEXT ⇥ CMDSFB ⇥ <token>;<offset>;<data>`, so token and offset stay visible. This
replaces the earlier display, which cut the base64 after 16 characters. The rule depends on the
direction, not on the look of the field: a `CMDSFB` received from the device is a request
(`<token>;<offset>;<max>`) and is shown whole, and a block's base64 can consist of digits only, so
it cannot be told from a `max` by its content. Code: `hideBlockData` in
`src/core/transfer/protocol.ts`, used by the traffic display in `TerminalController`.
Consequences: a long upload prints two lines per block while `/raw` is on; the display is capped
by the terminal's 10,000-line limit, so `/raw off` before a large upload keeps the earlier output.

<a id="d-036"></a>
### D-036 · `/send` no longer checks the number of fields
2026-11-26 · accepted

Context: D-023 gave every message type a table of how many fields it takes and refused a message
that did not match, and required a non-empty control ID. `/send` is a low-level command, and the
table was only the author's reading of the protocol, so it got in the way (for example, the
file-transfer messages take arguments the table did not know).
Decision: the field counts and the "control ID needed" and "control ID not empty" checks are gone;
the user is responsible for what follows the type, and the fields are sent as given. What stays
is what protects the message framing or the session: the type must be one of the twelve known ones,
no field may contain a tab or line break (the tab is the field separator and the line break ends
the message; the app inserts the tabs), a `Device_ID` is needed except for `WHO`, and the message
may not exceed 1100 bytes. An empty field is written with quotes: `/send TEXT CMDSFQ ""` (and no argument at all is
`/send TEXT CMDSFQ`, see D-037). The
type list and the size limit were not part of the request and were left as they are; they can go
the same way if they get in the way.
Consequences: `/send TEXT`, `/send STATUS x` and the like are now sent, and the device may ignore
or misread them. The help line reads `/send <TYPE> [fields…]`. Code: `src/core/cli/send.ts`.

<a id="d-037"></a>
### D-037 · The status query `CMDSFQ` has no argument
2026-11-26 · accepted

Context: D-033 sent the query as `\t<id>\tTEXT\tCMDSFQ\t\n`, with an empty argument, because
`TEXT` messages in this app always carried one field after the control ID (an earlier change had
set exactly this form). Tests on the real device showed that the device does not accept it.
Decision: the query is sent as `\t<id>\tTEXT\tCMDSFQ\n`, with nothing after the control ID. To make
this a choice and not an accident, a `TEXT` message with no argument is now a different thing from
one with an empty argument all the way down: `msg.text(deviceId, controlId)` without text
(`codec.ts`), `Session.sendText(controlId)` without a value, and `TransferLink.sendText(controlId)`
without a payload send no field; passing `""` still sends an empty one. `FileUploader` sends every
status query, the one on opening the tab, after a reconnection, and on each rung of the quiet
ladder, without an argument. The other transfer messages (`CMDSFS`, `CMDSFB`, `CMDSFA`) keep their
payloads, which carry the protocol's fields.
Consequences: this replaces the "empty argument" decision in D-033 and the earlier note in
FILETRANSFER.md ("No argument"). Other messages may turn out to need the same treatment; the author is testing
them, and each one is a one-line change in `FileUploader`. Tests check the exact bytes for
`msg.text`, the session, the uploader's fake link (every query, on every rung) and `/send`.

<a id="d-038"></a>
### D-038 · Real file access, and "Send again" for past uploads
2026-11-26 · accepted

Context: each finished upload gets a button that sends the same file again under the same target
name, re-reading the file from disk (it may have grown or shrunk) and, if it is gone, showing a
message on the screen without starting. The plain file input of D-034 cannot do that: it gives no
path, and Chrome refuses to read a `File` that changed after it was chosen. Asked, the answers were
real file access in both builds, and a button that also works after a restart.
Decision: a `FileSource` (`src/core/transfer/fileSource.ts`) with `pick`, `read(ref)` and `retain`,
and a stored `FileRef` per history entry (`path` or `handle`). Desktop: Tauri's dialog and fs plugins
by path, with `tauri-plugin-persisted-scope` so that chosen files stay readable after a restart; the
window's capability allows only `dialog:allow-open` and the fs read, stat and exists commands, with
no static scope, so only files the user chose can be read. Web: the File System Access API
(`showOpenFilePicker`), the handle kept in IndexedDB (a handle cannot go in localStorage) and
`handle.getFile()` for a fresh read, asking for permission first thing in the click; a browser
without the API keeps the plain input, and there the button asks the user to choose the file again,
with the target name filled in (as it does for entries that predate the feature). Failures are
`missing`, `denied`, `forgotten` (the browser lost the handle) or `unreadable`, worded for the screen
by `describeReadFailure` and shown under the entry; `prepareRestart` (`restart.ts`) decides what the
button does and never starts anything itself. Sending the form also reads the file afresh, so what
is sent is what is on disk then. A size that differs from the last upload is noted, not refused.
Handles that no history entry refers to are deleted when the tab is created, and all of them on Clear.
Consequences: this supersedes D-034's "no Tauri dialog or filesystem plugin": the desktop app now
carries three plugins and four capabilities, and the history stores full file paths (never contents).
The web logic is tested with fake handles, and was run in Chrome with real handles from the page's
private file system (change, removal, reload); the desktop plugins, and the persisted scope after a
restart, are only checked by the manual list in UPLOAD_UI.md. Firefox and Safari get the fallback.

<a id="d-039"></a>
### D-039 · `/raw` is remembered, and Enter connects to the last device
2026-11-26 · accepted

Decision: the state of `/raw` is kept in the browser's `localStorage` (key `bleterm.raw`, `1` or `0`,
shared by the simulator and real sessions, like the input history). It is read when the terminal
starts and written by every `/raw on` or `/raw off`; a wrong argument saves nothing. When it starts
on, the terminal says so ("Raw traffic is shown, as last time; /raw off hides it"), so the extra
output is not a surprise. Missing or unreadable storage means off. Separately, the startup question
about the last device (D-030) now has yes as its default: the prompt reads `(Y/n)` and a bare Enter
connects. The default belongs to each question, not to the mechanism: the takeover question of the
web build (D-027) keeps `(y/N)`, because it disconnects another user. For both, `y` and `yes` in any
case are yes, and anything else typed, including a command, is no, so a stray line never counts as
agreement even where yes is the default; Escape is always no. Code: `FlagStore`
(`src/core/persist/flag.ts`), `parseAnswer` (`src/ui/confirm.ts`), the `defaultYes` argument of
`confirm`.
Consequences: the `storage` prop of `TerminalView` (was `historyStorage`) now serves the history and
this setting. A user who types something other than Enter, `y` or `yes` at the connect question gets
no connection, as before.

<a id="d-040"></a>
### D-040 · "Send again" is an item of an Actions menu
2026-11-26 · accepted

Decision: the "Send again" button of D-038 became a menu: each finished upload has an "Actions ▾"
button that opens a small menu with one item, "Send again", so re-sending takes two clicks, and the
menu is where further actions will go. It is a reusable component (`ActionMenu.vue`) built to the
WAI-ARIA menu-button pattern: `aria-haspopup`, `aria-expanded`, `role="menu"` and `menuitem`, an
accessible name that says which upload it belongs to ("Actions for fw.bin (/fw.bin)"), keyboard
operation (Enter, Space and the arrows open it; arrows, Home and End move, skipping disabled items;
Escape closes and returns the focus; Tab closes), and closing on an outside click, a scroll or a resize.
The menu is `position: fixed`, so the history list's own scrolling does not clip it, placed below the
button or above it when there is no room (`menuPosition`, `nextMenuIndex` in `menuNav.ts`, both
tested). The button is disabled, and an open menu is closed, while an upload runs or the link is not
ready, as the old button was; while the file is being read it reads "Reading…". Adding an action means
one entry in `ENTRY_ACTIONS` and a case in `onEntryAction` in `UploadView.vue`.
Consequences: one more click than before for the common case, by request. Checked in Chrome: open,
Escape, outside click, and two clicks re-sending a file; the keyboard navigation is covered by the
unit tests of `nextMenuIndex`.

<a id="d-041"></a>
### D-041 · The Layout tab reuses the uploader
2026-11-26 · accepted

Context: a tab that sends typed text as the file `/DashLayout_<version>.txt`, "using the same upload
method as the Upload tab", without duplicating the protocol.
Decision: the layout is just another file. `layoutFile(text, version)` (`src/core/transfer/layout.ts`)
makes an `UploadFile` (UTF-8; the text is pre-processed first, see D-045) and `LayoutView` calls the shared
`FileUploader.start(file, target, { origin: "layout" })`; nothing of the protocol, the retries or the
loss recovery is repeated. Two small changes make that possible without special cases: `start` takes an
optional `origin`, a label carried in `UploadJob.origin` and stored in the history entry, and the
progress panel (`UploadProgress.vue`) and the job and link state (`useUploadState`) are shared by both
tabs instead of living in the Upload view. The Upload view records every job of the shared uploader, so
layout uploads show in its history. Their entries have no Actions menu (no file to read again;
`origin` set and no file reference), since "choose the file again" would make no sense; the layout is
sent again from its own tab, whose text stays. The version was first 1 to 5 characters of `[a-zA-Z0-9._]` (since changed to digits only, D-043):
invalid characters are removed as they are typed or pasted and the field holds at most five;
an empty version is refused (the name would be `/DashLayout_.txt`); empty text is refused too, since an
empty file is refused by the uploader. The tab badge shows the percentage on the tab that started the
upload. The layout text and the version are not saved between runs. The text area, which the global
dark style did not cover, is styled like the other fields.
Consequences: one upload at a time across all tabs; the Upload view must stay mounted for layout uploads
to be recorded (it is, as panels are hidden, not removed); `validateLayoutVersion` and
`sanitizeLayoutVersion` are tested, and a layout was sent to the simulated device and checked byte for
byte, including accented characters.

<a id="d-042"></a>
### D-042 · A reminder to run `dashio layout <version>` after a layout upload
2026-11-26 · accepted

Decision: when an upload started from the Layout tab succeeds, the tab shows "Layout uploaded. Don't
forget to run `dashio layout <version>` in the terminal." with a Dismiss button. It is a reminder only:
the app does not run the command, which is a device command typed in the Terminal tab. The version
comes from the target name of the job that finished (`layoutVersionFromTarget`), so editing the version
field after sending does not change it. The rule is `nextReminder` in `layout.ts`: a layout upload
starting clears it, a layout upload succeeding sets it, and every other event leaves it alone, in
particular progress events and uploads from the Upload tab, so that the reminder is not lost before the
command has been run; failed and cancelled uploads show none. It is kept in the Layout view's memory,
not in storage: it is gone after a reload.
Consequences: the message is on the Layout tab, not in the terminal, so someone who left that tab
immediately may not see it (the Layout tab label does not flag it); it is the place the user is looking
at when the upload ends. Running the command from the message with one click is a possible later
addition. The rule is unit-tested; the display was checked in Chrome.

<a id="d-043"></a>
### D-043 · The layout version is a non-negative integer, converted when it is used
2026-11-26 · accepted (merges the former D-043 and D-044)

Decision: the version of a layout (D-041) is a non-negative integer: one to five digits `0` to `9`, so 0 to
99999. This replaced the first rule (letters, digits, `.` and `_`). Everything that is not an ASCII digit,
including signs, dots, spaces and the digits of other scripts, is removed as it is typed or pasted
(`v 1-2.5!` becomes `125`), the field holds at most five, and an empty version is refused. The numeric
keyboard is requested on devices that have one (`inputmode="numeric"`).

The device expects a number, so the version is converted to an integer where the file name and the command
are built: `007` becomes `7`, `000` becomes `0`, `0100` becomes `100` (`normalizeLayoutVersion` in `layout.ts`,
applied inside `layoutFileName` and `layoutCommand`, so no caller can forget it). The first version of this
rule kept leading zeros as typed; that was changed for this reason. The field is not rewritten while the user
types, since a "0" followed by a "7" would jump around; it keeps the typed text and the hint shows the outcome,
with "(leading zeros removed)" when it differs. `layoutVersionFromTarget`, which recovers the version for the
reminder of D-042, accepts only the form the app produces (`0`, or a non-zero digit followed by up to four
digits).

Consequences: a version such as `1.2` or `v3` can no longer be sent; if the device needs one, the rule is a
single pattern in `layout.ts` (`DIGIT`) and its messages. Two typed versions can give the same file (`7` and
`007`); the history shows the name as sent, and entries from before the change keep their names (an old
`/DashLayout_1.2.txt` gets no reminder if replayed, and has no Actions menu anyway). Code:
`src/core/transfer/layout.ts`. The screen is described in UPLOAD_UI.md, "The Layout tab".

<a id="d-044"></a>
### D-044 · The layout version is converted to an integer
2026-11-26 · merged into D-043

The conversion of the version to an integer (`007` gives `7`) is part of D-043 now. The number is kept so that
references to it stay valid.

<a id="d-045"></a>
### D-045 · The layout is cleaned and checked as base-64 before it is sent
2026-11-26 · accepted

Context: what the user enters in the layout text area is base-64 text, usually pasted from elsewhere, with
quotes, indentation and line breaks around it.
Decision: `prepareLayout` (`src/core/transfer/layout.ts`) turns the input into the file's contents in three
steps, and the layout is sent only when all three succeed: (1) every line loses the spaces, tabs, carriage
returns and double quotes at both ends; (2) the lines are joined and all whitespace that remains is removed;
(3) the result must be standard padded base-64, checked by `base64Problem` (`protocol.ts`, the same rule as
`fromBase64`, but giving the reason). The exact rules and the messages are in UPLOAD_UI.md, "The Layout tab".
The check happens at the moment of sending (a red message, no upload, nothing in the history), so it cannot be
skipped, and also while the user types (a line under the text area). A character that does not belong is
reported with the number of its line in the original input, which is what the user can act on. The Send button
stays enabled while the text is invalid, on purpose: pressing it is what explains the problem.
Interpretation, to be confirmed: the cleaned text is what goes into the file, as text; it is **not decoded**.
The upload already carries file bytes as base-64 blocks, the file is a `.txt`, and the request said the result
is "sent". If the device wants the decoded bytes, it is one call in `LayoutView` (`fromBase64(result.value)`
instead of the text).
Consequences: an input with a comma, a bracket or a stray quote inside a line (for example a pasted JSON list)
is refused, not repaired. The file contains no line break, so it is one line of up to the whole layout. Tests
cover each step, the order, CRLF and lone CR, the reasons and line numbers, and an end-to-end upload of a messy
multi-line input to the simulated device.

<a id="d-046"></a>
### D-046 · Firmware upload is a tab of its own, sending as `:OTA`
Context: the device installs a file uploaded under the name `:OTA` as new firmware. The request: choose
between a normal file and a firmware image, as two tabs; the firmware dialog filters `*.bin`; no target
name field; the rest, and the list of uploads, as for files.
Decision: `UploadView` takes a `kind` (`file` or `firmware`) and is used by both tabs, so nothing of the
upload is duplicated. A firmware upload is started with target `:OTA` and `origin: "firmware"`.
`validateTarget` still insists on a leading `/`; the uploader checks with `validateUploadTarget`, which
also lets exactly `:OTA` through, so the Upload tab cannot send it by typing. The file dialog takes
options (`PickOptions.extensions`) in both file sources. The two tabs share one history store and one
stored list; each shows and clears its own entries (`UploadHistoryStore.clear(only)`), and the handles of
stored files are kept for the entries of both.
Not done, on purpose: no confirmation before sending firmware (say if wanted). Tests: the target rules, the start message and a full upload to the simulated device
as `:OTA`, the dialog filters of both builds, and clearing one part of the list; checked in Chrome
against the simulator with a stubbed file picker (the native dialog cannot be driven).

<a id="d-047"></a>
### D-047 · The firmware image is checked as an ESP32 application image, and a bad one blocks Send
Context: the Firmware tab only filtered by extension, which does not tell a firmware from any other `.bin`.
Decision: before sending, the file is parsed as an esp-idf application image (see UPLOAD_UI.md, "The
Firmware tab", for the checks). Failing blocks Send (chosen over a warning) and says why on screen; the
check runs when the file is chosen, on the bytes read at Send (the file may have changed), and for "Send
again". Any ESP32-family chip is accepted (chosen over a fixed chip) and its name is shown, with project name,
version and build time from the application descriptor. The SHA-256 is verified when the image has one
and `crypto.subtle` exists. Secure-boot signatures are not verified (the public key is not known to the app).
Consequence: a valid image for the wrong product, or for another ESP32 chip than the device's, passes;
restricting the chip would be one comparison on `chipId`. Tests build synthetic images and cover: good
image with and without hash, trailing data, chips, segment count limits, files that are not images, every
truncation length, damage in each region, a wrong hash with a right checksum, a bootloader, odd text in the
descriptor; checked in Chrome with a text file named `.bin` (refused) and a crafted image (accepted and sent).

<a id="d-048"></a>
### D-048 · A write that never finishes must not block the queue
Context: during a firmware upload the device asked for offset 104625 about 25 times; the app had sent
that block once (`tx ... <data>`) and then sent nothing, not even the user's commands, until the device
gave up with "Timed out waiting for data". All messages go through one queue, and the first write
(BLE write with response) had never returned, so everything queued behind it. Nothing had a time limit.
Decision: a 5 s limit on each BLE chunk write in the bridge (it also releases the write lock), a 10 s limit
on a message in `Session.send` as a backstop for other transports. A timed-out write fails with a clear
message. (A first version also skipped a block request for an offset being written; D-049 replaced that.)
Not known: why the device stopped acknowledging that write (a busy flash write is likely); this change
makes the app recover and stay usable, it cannot make the device answer. The next failure will show a
write error in the terminal instead of silence, which helps find the cause. A slower device may need the
5 s raised: it is one constant.
Tests: a stuck write fails after the limit and the next message goes through; a user command waits only
as long as the stuck write; the Rust bridge builds (a timeout around a hardware call cannot be unit tested here).

<a id="d-049"></a>
### D-049 · Always answer a block request; abort on a loop or on 30 s of silence
Context: after D-048 the app skipped requests for a block it was still writing, which breaks the protocol's
simple rule that a request is answered. Requested: always reply with the requested block, even a resend;
abort when more than 10 requests in a row ask for an already-sent block; abort when no block request
(new or old) comes for 30 s while active.
Decision: the skip was removed. A request is a repeat when its offset is at or before the furthest offset
asked for so far; a new block resets the count (interpretation: "consecutive" is across all old blocks,
not only one offset). The 11th repeat aborts without an answer. A separate timer, armed by each valid
request and not by statuses, aborts after `noRequestTimeoutMs` = 30 s. Both abort with `CMDSFA` and a message
on screen. Both are in `UploadOptions`.
Interactions to know: (1) with the defaults the quiet ladder (10 s steps) now ends at 30 s, so it has two
rungs, not three, and its old "stopped responding" end is unreachable; lower `quietTimeoutMs` for more rungs.
(2) A device that never repeats its own requests on a link with 20% loss used to be mended by the ladder in
the long run; with 30 s it is aborted more often (the test of that case now sets the 30 s rule aside). The
real device repeats its requests, as the trace of the failed upload showed. (3) A device that is slow for
more than 30 s between blocks, answering queries with progress, is aborted: statuses do not extend the time.
Tests: every repeat answered up to 10 and the 11th aborts; a new block resets the count; any old block counts;
ignored requests and statuses do not; reconnection resets; the 30 s timing exactly (29.999 s alive), restarted
by new and old requests, not by statuses or ignored requests, not before the first request, not while paused
(30 s from the next request), not while cancelling, and a different setting.

<a id="d-050"></a>
### D-050 · Slow writes are reported on screen
accepted

A write that is not accepted within `slowWriteMs` (500 ms, `SessionOptions`) is reported in amber, whether
or not `/raw` is on: once while it is still pending (`Write not accepted after 500 ms: CMDSFB, 160 bytes,
write without response; 3 more waiting behind it`), and once at its end (`Write accepted after N ms` or
`Write failed after N ms: <reason>`). Each line has an `HH:MM:SS.mmm` time. Purpose: to tell whether the
link stops taking writes. With btleplug 0.13 on macOS, a write without response is queued until
CoreBluetooth signals `peripheralIsReadyToSendWriteWithoutResponse`, so for that write type a pending write
can only be waiting for that signal; for a write with response it waits for the device's acknowledgement.
The line names the write type for that reason. The app cannot see inside CoreBluetooth, so this shows the
symptom and its duration, not the signal itself. Note: when our 5 s Rust timeout drops a queued write, btleplug
keeps its data queued and sends it when the signal finally comes (stale blocks may then arrive late).

<a id="d-051"></a>
### D-051 · Local btleplug patch for write-without-response stalls on macOS
accepted

Problem: on macOS btleplug queues a write without response while CoreBluetooth's
`canSendWriteWithoutResponse` is false, and releases it only when CoreBluetooth calls
`peripheralIsReadyToSendWriteWithoutResponse`. In real uploads the flag stayed false for seconds to minutes
while the link worked (D-050 showed the stall; the diagnostic run showed `canSendWriteWithoutResponse=false`
all the time, never a late callback; a run with the fallback below finished the upload, with 42 blind writes,
so the device and the radio were fine). A disconnect and reconnect cleared it. Cause on Apple's side; related
reports: the Apple Developer Forums post "The system does not return peripheralIsReadyToSendWriteWithoutResponse
for a long time", and btleplug PR #506 (iOS background, opt-in, not merged).

Fix: btleplug 0.13.5 is copied to `vendor/btleplug` and used through `[patch.crates-io]` in the workspace
`Cargo.toml`. Changes are in `src/corebluetooth/internal.rs` and the new `src/corebluetooth/bleterm_diag.rs`:
- **Fallback (on by default).** A queued write that waited 500 ms (`BLIND_AFTER`) is sent although the flag is
  still false ("blind write"). The switch: environment variable `BLETERM_BLIND_WRITE_FALLBACK=0` turns it off
  (any other value, or none, leaves it on). 500 ms because in the field the flag never cleared within 2 s and
  no write was ever released late by the callback (0 "slow callback" lines), so waiting longer bought nothing.
  Risk: CoreBluetooth may drop a write sent while not ready. The file protocol tolerates that: the device asks
  again for a block it did not get, and the app answers every request (D-049).
- **Polling.** While a write queue is not empty, a 50 ms timer (absolute deadline, so notifications cannot
  starve it) drains the queue whenever the flag is true, even if the callback was lost.
- **No late sends.** Queued writes whose caller already gave up (our 5 s timeout) are dropped, not sent late.
- **Log.** Every line starts with `BLETERM-DIAG HH:MM:SS.mmm` (local time) and goes to stderr and to
  `~/Library/Logs/BLEterm/ble-diag.log`:
  - `BLIND WRITE: canSendWriteWithoutResponse is still false after N s; sending anyway`: the fallback fired.
  - `STUCK: oldest queued write has waited N s, K queued, canSendWriteWithoutResponse=true|false (...)`, from 1 s
    on, once per second per device. With the fallback on it appears only if the blind write cannot happen.
  - `LOST CALLBACK: released N write(s) by polling ...`: the flag was true and our timer released the writes,
    without the callback. (Before this change the line was also printed for blind writes: a labelling bug, fixed.)
  - `SLOW CALLBACK: ... only after N s`: the callback came, 250 ms or more late.
  - `dropped N queued write(s) whose caller had already given up`.
Remove the patch when upstream fixes the problem (see the issue we opened on btleplug).

<a id="d-052"></a>
### D-052 · Stale messages are withdrawn from the write queue
accepted

After a stuck write, the block replies queued behind it (one per repeated request) each took their own 5 s,
so `CMDSFA` went out 50 s late and typed commands waited 100 s or more. `Session.sendText` has a new option
`skipIf`, checked when the message's turn comes in the operation queue (not at submission); if it returns
true the message is dropped unsent and the promise resolves. The uploader passes
`skipIf: () => this.running !== r` for block replies and quiet-timer status queries, so once an upload has
ended (finished, failed, aborted, cancelled) its queued replies cost nothing and the abort follows the write
in progress at once. Not withdrawn, on purpose: the start (`CMDSFS`), the abort (`CMDSFA`) and the status
query after a reconnection. Replies of a running upload are never withdrawn, so "always answer a block
request" (D-049) is unchanged, and a reply of an old upload is not mistaken for one of the next (the test is
per upload object). Replies for the same running upload that pile up behind a slow write are still all sent,
in order; the device ignores a block at an offset it is already past.

<a id="d-053"></a>
### D-053 · Resent bytes, speed, time remaining, and the time and speed of past uploads
accepted

- **Resent bytes** (`job.resentBytes`): each block handed to the link is compared with `sentThrough`, the end of
  the furthest block handed over so far; the part of the new block below it counts as resent. So a repeated
  request, a re-send after silence, or a block that starts earlier but overlaps all count, new blocks do not.
  It counts when the block is queued: a block that then fails to go out (or is withdrawn, D-052) still counts.
  Shown while uploading and after it, as "re-sent N".
- **Speed** (`src/core/transfer/rate.ts`): an exponentially weighted average with a 3 s time constant, as asked.
  Not the usual "smooth the instantaneous rate" form: with reports at irregular times (one per block request,
  a few ms to seconds apart) that form starts low and jumps when two reports come close together. Instead
  the bytes and the seconds are each averaged with weight `exp(-age/3 s)` and the speed is their ratio, which is
  exact for a steady rate whatever the spacing, starts right at the first report, and moves 1 - 1/e (63%) of the
  way to a new rate in 3 s. Progress is the offset the device is known to hold (`job.offset`). The clock starts
  at the first block request, not at the start of the upload, so the handshake does not lower it. The state is
  kept as plain numbers in the job (`job.rate`) and read with `rateAt(state, now)`; with no new data the
  speed falls by itself (as if zero bytes came in), so the screen shows a stall as a falling speed.
- **Time remaining**: bytes left over the speed, shown as "about m:ss left" while sending and not paused; not
  shown when the speed is below 1 B/s (it would be meaningless). It grows during a stall because the speed falls.
- **History**: an entry gets `durationMs` (finish time minus start time, handshake included) and `transferred`
  (bytes the device held at the end, the whole file after a success) when its status changes to an end state.
  The list shows the duration and the average speed `transferred / duration`, which for a failed or aborted
  upload is the average over the part that went through. Entries stored before this change, or left by a
  closed page, show neither. Unusable stored numbers are dropped, not the entry.

<a id="d-054"></a>
### D-054 · Compression of uploads with tamp
2026-11-28 · accepted

- **Protocol**: `CMDSFS` has a new field right after the token: `U` (as it is) or `T<window>-<uncompressed
  size>` (tamp stream). `size` is the number of bytes sent, because everything the device sees is in sent bytes:
  block offsets, `sizeReceived`, the capacity of the stream. `crc32` is of the original file, which is what the
  device can check after decompressing. The format of the field is in `protocol.ts` (`encodeCompression`,
  `parseCompression`, which refuses windows outside 8 to 15) so more types can be added next to `T`.
- **Library**: `@brianpugh/tamp` (WebAssembly), loaded by a dynamic import on first use, so nothing is loaded when
  compression is off. Settings: window 10 (1 KiB on the device), literal 8, extended and lazy matching on (the
  latter only costs time here; the device cannot tell). The window is a constant (`TAMP_WINDOW_BITS`); making
  it a setting would be easy. It works in the browser, in the desktop webview and in Node (tests).
- **When it is used**: `FileUploader.start(file, target, { compress })`. The file is compressed before the job is
  created, which takes a moment (the checks for a running upload and a ready link are made again afterwards). A file that
  does not get smaller, or a failure to compress, is sent as `U` and the job carries `compressionNote`, shown in
  the progress. The job has `originalSize` (the file) and `size` (the bytes sent); the history entry keeps the
  file size in `size` and, when compressed, `compressedSize`.
- **UI**: one "Compress (tamp)" box on the Upload and Firmware tabs, the same setting on both (owned by
  `MainView`, kept in browser storage under `bleterm.compress`, **on by default**). It cannot be changed while
  an upload runs. The Layout tab sends `U`: its files are small.
- **Simulated device**: understands the field and decompresses (asynchronously) before the CRC check, with errors
  for an unknown field, a size mismatch and a stream that does not decode. Tests that use WebAssembly load
  it once with real timers before the fake ones start.
- **Not decided here**: what the device does with a stream that has errors in the middle (it only learns of them
  when decompressing), and a resume after a reconnection (works as before: offsets are in sent bytes).

<a id="d-055"></a>
### D-055 · The `fileCompression` capability decides what uploads offer
2026-11-29 · accepted

- `FW_CAP` may have `fileCompression`, an array of `CMDSFS` compression values. `Session` now emits
  `capabilities` when they arrive and when they are forgotten (new connection), so the tabs follow them.
  `compressionSupport()` (`compressionSupport.ts`) turns them into `{ plain, tamp: {window}, usable }`.
- Not reported (older firmware) means plain only: the box is hidden and `U` is sent, since such firmware has no
  way to be told otherwise. `U` and `T…`: the box is shown. `T…` only: the box is hidden and files are always
  compressed, also when that makes them larger (`allowPlain: false`; the `U` fallback would be refused). Neither:
  the Send button of the Upload, Firmware and Layout tabs is disabled with a reason.
- A `T<n>` entry sets the window; `T` alone means 10; a window outside 8 to 15 makes the entry unusable.
- Not decided: what the entries after `T<window>` (`T10-...`) would mean; they are ignored.

<a id="d-056"></a>
### D-056 · Release builds on GitHub Actions, unsigned
2026-11-29 · accepted

- `.github/workflows/release.yml` runs on a pushed tag `v*` (or by hand from the Actions tab with a tag name). It runs the
  tests (`npm test`, the web build, `cargo test` for the ble and server crates), creates a **draft** release,
  then builds in parallel on macOS Apple Silicon, Windows x64 and Linux x64.
- Each build attaches the desktop installers (`tauri-action`: `.dmg`, `.msi` and `.exe`, `.deb`, `.rpm`, `.AppImage`)
  and an archive of `bleterm-server` with `dist-web/` next to it (run it from the unpacked folder).
- Decided: **no code signing** for now (Apple Developer ID and notarization, Windows certificate), so macOS and Windows
  warn on first start; **no Intel Mac** build. Linux arm64 and Windows arm64 are not built either.
- The release stays a draft so that it is reviewed and published by hand. The version in `package.json`,
  `Cargo.toml` and `tauri.conf.json` is not checked against the tag: change the three before tagging.
- Not tried yet: nothing has run on GitHub. Expect a fix or two on the first run (Linux libraries, AppImage).

<a id="d-057"></a>
### D-057 · Sending a command scrolls the output to the bottom
2026-12-07 · accepted

- Context: the output follows new lines only while it is at the bottom (D-018). A user who had scrolled up and then typed
  a command saw nothing happen: the echoed line and the reply were added out of sight.
- Decision: pressing Enter scrolls the output to the bottom (nothing changes if it is already there), for a command and
  also for the answer to a yes/no question. From then on the output follows as usual. Tab completion lists and other
  keys do not scroll.
- The scroll is synchronous and happens before the input line is echoed: the echo is printed through `print()`, which
  decides whether to follow by looking at the position at that moment.

<a id="d-058"></a>
### D-058 · Messages nothing interprets are kept per control ID and shown in the Messages tab
2026-12-07 · accepted

- Context: the device sends messages for controls the app has no use for (sensor values, other selectors, buttons).
  They were dropped, so there was no way to see what the device sends besides turning `/raw` on and reading the traffic.
- Decision: `Session` keeps each received message that no part of the app consumes in `session.unhandled`
  (`UnhandledStore`, `session/unhandled.ts`), per control ID (the first field after the message type), and emits an
  `unhandled` event. A message is kept unless it is: `WHO` or `CONNECT`; a `SLCTR` for `CMDSVC` or `CMDCMD`; `FW_CAP`;
  a `TEXT` for one of the file-transfer controls (`CMDSFQ`, `CMDSFS`, `CMDSFB`, `CMDSFA`); or a `LOG` for `CMDRES` or
  `CMDEVT`. So `TEXT` for `CMDLN` or `CMDARG` and `SLCTR` for `CMDARG`/`CMDRUN` are kept, as is any message without a
  known meaning. `TEXT` messages are still also emitted as `text`, which the uploader reads.
- Each message is kept with the time the whole line was received, its type and the data after the control ID
  (fields joined by a tab). **Each control keeps at most `maxUnhandledPerControl` messages** (session option, default
  100); a newer one beyond that drops the oldest of the same control, never another control's.
- The store is emptied when a new connection is made with `connect()` (messages of an earlier device would mislead) but not
  by an automatic reconnection, and by the Clear button of the tab.
- The **Messages** tab (`MessagesView.vue`) lists the control IDs sorted by name, each with its last message, the time it
  was received (`HH:MM:SS.mmm`) and how many are kept. A control ID opens its messages, newest first, with a button back to
  the list. Both views follow new messages live. The view stays mounted while hidden, like the terminal.
- Not decided: persisting the messages across runs; filtering or searching them; a per-control limit.

<a id="d-059"></a>
### D-059 · A scan runs until the user connects to a device
2026-12-08 · accepted

- Context: a scan stopped by itself after 10 s ("Scan finished: n device(s)"). A device that started advertising later, or
  one the user was slow to pick, needed another `/scan`.
- Decision: `/scan` and the automatic scans (at startup, after `/disconnect`, after a reconnection gives up) have no
  duration. They go on, listing each new device as `[n] name rssi`, until a connection is started: `connectTo` stops the
  scan first, for `/connect` and for accepting the startup proposal alike. The "Scanning for DashIO devices…" line says so.
  The "Scan finished" message is gone, and so is the controller's `scanDurationMs` parameter.
- The startup proposal of the remembered device (D-030) no longer ends with "was not found": it stays pending until the
  device shows up, or until `/scan`, `/connect` or `/disconnect` cancels it.
- A connection that fails leaves the app idle and **not scanning** (as before: D-024); the list on screen is still valid and
  `/connect <n>` tries again, or `/scan` scans again. `/scan` while scanning starts a fresh scan and a fresh list.
- Cost: the radio scans for as long as the user does nothing, which uses more power than 10 s did; and a device that
  advertises with a changing address can add lines to the list indefinitely.
