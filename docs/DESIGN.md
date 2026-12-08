# bleterm — Design

Status: terminal, file upload (Upload, Firmware and Layout tabs), the Messages tab and web build done; releases are built on GitHub (D-056).
What is still open is in sections 8 and 9.

bleterm is a desktop application for macOS, Windows and Linux that talks to a single
[DashIO](https://dashio.io) device over Bluetooth Low Energy (BLE) and presents a
terminal-like command line. Low-level choices made during the build are recorded in
[DECISIONS.md](DECISIONS.md).

## 1. Goals (MVP)

- Discover DashIO devices over BLE and connect to one chosen by the user.
- Let the user type commands of the form `service command [argument]`, send them to the
  device, and print the device's output as it arrives, terminal-style.
- Run as a downloadable binary on macOS, Windows and Linux; signed installers later.

Out of scope for the MVP: TCP and MQTT connections, several devices at once, DashIO
controls other than the command controls below, graphical dashboard rendering.

## 2. Protocol summary

DashIO messages are UTF-8 text: `\t<Device_ID>\t<Type>\t<Control_ID>\t<data>...\n`.
Fields are separated by tabs; a newline ends a message; several messages may be
concatenated. Reference: *DashIO Protocol Definition V5* (April 2025).

Connection handshake (from the app):

1. `\tWHO\n` → device replies `\t<Device_ID>\tWHO\t<type>\t<name>[\t<cfgRev>]\n`.
2. `\t<Device_ID>\tCONNECT\n` → device replies `CONNECT`. When the device has a passkey
   set, it starts BLE pairing at this point and replies only after bonding.
3. `\t<Device_ID>\tSTATUS\n` → device sends the current value of every control.

BLE specifics (DashIO Arduino library):

| Item | Value |
|---|---|
| Advertised name | starts with `DashIO_` |
| Service UUID | `4fafc201-1fb5-459e-8fcc-c5c9c331914b` |
| Characteristic UUID | `beb5483e-36e1-4688-b7f5-ea07361b26a8` (notify + write without response) |
| MTU | negotiated per connection (253 measured on macOS with an ESP32); writes and notifications are split at MTU − 3 |
| Device receive buffer (ESP32) | 512-byte ring buffer, drained one message per `loop()` |

## 3. Command model

The device exposes five controls used for the command line:

| Control | DashIO type | Direction | Purpose |
|---|---|---|---|
| `CMDSVC` | Selector (`SLCTR`) | both | Service list (items) and selected service (index) |
| `CMDCMD` | Selector (`SLCTR`) | both | Command list of the selected service and selected command |
| `CMDARG` | Text box (`TEXT`) | app → device | Argument string |
| `CMDRUN` | Button (`BTTN`) | app → device | Execute the selected command with the argument |
| `CMDRES` | Event log (`LOG`) | device → app | Output lines, each with a colour (`CMDEVT` is accepted too) |
| `CMDLN` | Text box (`TEXT`) | app → device | Whole command line, when the firmware supports it (see below) |
| `FW_CAP` | Text box (`TEXT`) | device → app | Firmware capabilities as JSON, e.g. `{"fw_ver": "1.0.0", "hasSetLayout":1, "fileCompression":["U","T10"]}` |

**Firmware capabilities.** The app keeps the last `FW_CAP` value of the current
connection as `firmwareCapabilities` (all keys, with `fw_ver`, `hasSetLayout` and `fileCompression`
interpreted) and forgets it on every new connection. Behaviour that depends on it:

- `fw_ver` not null: a command is sent as a single message,
  the text control `CMDLN`: `\t<Device_ID>\tTEXT\tCMDLN\t<service> <command>[ <argument>]\n`, instead of the
  four-message sequence below. Validation and the argument rules are the same.
- `fileCompression` (an array of `CMDSFS` compression values, `U` and `T<window>`): decides whether the upload
  screens offer compression, send plain files only, or refuse to send (D-055). Not reported: plain only.

Executing `wifi scan --all` without `CMDLN` support:

```mermaid
sequenceDiagram
    participant U as User
    participant A as App
    participant D as Device
    U->>A: wifi scan --all
    A->>D: SLCTR CMDSVC <index of "wifi">
    alt "wifi" command list not cached
        D-->>A: SLCTR CMDCMD <idx> <wifi commands...>
    end
    A->>D: SLCTR CMDCMD <index of "scan">
    A->>D: TEXT CMDARG "--all"
    A->>D: BTTN CMDRUN
    D-->>A: LOG CMDRES <time> <color> <lines...>   (any time, any number)
```

Rules:

- Service names come from the `CMDSVC` items sent by the device in its `STATUS` reply.
  Command names come from `CMDCMD` items, which depend on the selected service.
- Command lists are cached per service and stay valid until the next connection.
  Right after connecting, the app selects every service once to learn all lists, then
  restores the original selection.
- The device sends a command list only when the service selection **changes**. Learning
  therefore starts at the service after the current one and ends back on the current one,
  so every step is a real change. A service that does not answer within 3 s is reported
  and skipped; learning continues.
- All four messages are sent every time (including an empty `CMDARG`), so a stale
  argument can never be executed. The app pauses 20 ms after `CMDSVC` (counted from the
  command list's arrival when the device sends one) and after `CMDCMD`, and 40 ms after
  `CMDARG`, before `CMDRUN`.
- The argument is limited to **1024 UTF-8 bytes**, after tabs and line breaks are replaced
  with spaces. Longer arguments are rejected, not truncated. Spaces and quotes are not
  special: the argument is the rest of the line after the whitespace that follows the
  command name, kept verbatim.
- Unknown services, unknown commands and over-long arguments are rejected before anything
  is sent to the device.
- Device output is printed whenever it arrives, independent of which command is running.
  Typing is never blocked. Timestamps are not shown.
- Output colours are DashIO colour names or hex codes (`#RRGGBB`) and are applied to
  the printed lines. Hex codes are used as given; common names are mapped to shades that
  are readable on the dark background; black and unknown values use the default colour.

## 4. Application commands

Lines starting with `/` are handled by the app and never sent to the device:

| Command | Purpose |
|---|---|
| `/scan` | Scan, listing DashIO devices as `[n] name rssi`, until you connect to one (D-059) |
| `/connect [n]` | Connect to device `n` of the scan list (no argument: the only device found) |
| `/disconnect` | Disconnect; also cancels a running reconnection |
| `/send <TYPE> [fields…]` | Send one custom DashIO message, with exactly the fields given: the app adds the `Device_ID` and the tabs, and does not check how many fields a type takes. Fields are separated by spaces; a field containing spaces is in double quotes (`\"` and `\\` escape) and `""` is an empty field. Refused only: an unknown type (`WHO`, `CONNECT`, `STATUS`, `BTTN`, `MENU`, `TEXT`, `SLDR`, `KNOB`, `DIAL`, `DIR`, `CLR`, `SLCTR`), tabs or line breaks inside a field, no `Device_ID` yet, more than 1100 bytes. Examples: `/send TEXT CMDLN "sys info"`, `/send TEXT CMDSFQ` (no argument), `/send TEXT CMDSFQ ""` (an empty argument) |
| `/info` | Connection details: state and uptime, BLE identifier, RSSI, MTU and write size, characteristics, DashIO `Device_ID`/type/name, traffic counters |
| `/services`, `/commands <svc>` | Show the cached lists |
| `/refresh` | Clear the cache, re-request `STATUS` and relearn every command list |
| `/raw on\|off` | Show raw protocol traffic, each line with its time (`HH:MM:SS.mmm`); the setting is remembered from one run to the next (browser storage) |
| `/history [list [n\|all]]`, `/history clear` | Show the last `n` typed lines (default 20) with their numbers, or forget the whole saved history |
| `/clear`, `/help`, `/quit` | Terminal housekeeping |

Tab completes app command names, service names, the commands of the typed service and
the service argument of `/commands` and the subcommand of `/history`; a second Tab lists the candidates when the word
cannot be extended further. Up and Down walk the input history (2000 lines, saved in the
browser's storage across runs), Escape clears the line,
Ctrl+L (or Cmd+K) clears the screen. Device commands typed while disconnected,
connecting or reconnecting are rejected with an error. The output follows new lines only while
scrolled to the bottom; sending a line (Enter) scrolls it to the bottom first, so the echo and the reply are
visible (D-057).

**Messages nothing interprets.** The device may send messages for other controls (sensor values, other selectors,
buttons). The app keeps them in memory per control ID, at most 100 per control (the oldest are dropped first), and the
**Messages** tab shows them: the list of control IDs with the last message and its time, and for one control all the kept
messages, newest first (D-058). The command, handshake, `FW_CAP`, file-transfer and `CMDRES`/`CMDEVT` messages are not
kept: the app uses them.

## 5. Connection lifecycle

```mermaid
stateDiagram-v2
    [*] --> Startup
    Startup --> Idle: last device not found
    Startup --> Proposed: last device found
    Proposed --> Connecting: user accepts
    Proposed --> Idle: user declines
    Idle --> Connecting: /connect
    Connecting --> Ready: WHO, CONNECT, STATUS, learn command lists
    Connecting --> Idle: failure
    Ready --> Reconnecting: link dropped
    Reconnecting --> Connecting: device seen again
    Reconnecting --> Idle: /disconnect or 15 s elapsed
    Ready --> Idle: /disconnect
```

- The last device is remembered (platform BLE identifier, name and DashIO `Device_ID`),
  saved each time a connection becomes ready. It is kept in the browser's `localStorage`:
  in the web build that is the browser that used the server, in the desktop app the
  webview's own storage on that machine. The simulator uses a separate key. On macOS the
  BLE identifier is a per-host UUID; on Windows and Linux it is the MAC address; in the web
  build it is whatever the server's Bluetooth stack reports, so a browser pointed at a
  different server simply does not find its remembered device.
- On startup the app scans; if the last device is found, it **proposes** it
  ("The last device, X, is here. Connect? (Y/n)") and waits for the user: a bare Enter, `y` or `yes`
  connects; `n`, or anything else typed, does not. It never connects
  automatically at startup. If it is not found, the proposal stays pending while the scan goes on. A
  manual `/scan`, `/connect` or `/disconnect` before the device appears cancels the
  proposal. Nothing is proposed when nothing is remembered or storage is unavailable.
- A scan (devices listed as `[n] name rssi`; it has no end of its own and stops when a connection is started, D-059) also starts automatically after
  `/disconnect` and after an automatic reconnection gives up. Cancelling a reconnection
  with `/disconnect` starts exactly one scan. A failed first connection does not scan.
- After an unexpected drop, the app reconnects automatically with backoff for up to
  **15 seconds** (configurable), then returns to Idle.
- After a reconnection, and after accepting the proposal, the `Device_ID` from `WHO` is
  checked against the stored one (a device that answers differently is refused); the
  command-list cache is rebuilt after every connection.
- Reconnection: scan until the same BLE identifier advertises, connect, then repeat the
  full handshake and learning; retry every second until the window closes.
- Handshake timeouts: `WHO` 5 s; `CONNECT` 30 s (the device starts pairing on `CONNECT`
  and replies only after bonding); service list in the `STATUS` reply 5 s; command list
  per service 3 s.

## 6. Architecture

```mermaid
flowchart TB
    subgraph Web["Tauri window (Vue 3 + TypeScript)"]
        TERM["Terminal view<br/>output, prompt, history, completion"]
        CORE["Core (pure TypeScript)<br/>command parser, vocabulary cache,<br/>session state machine, DashIO codec, line framer"]
        TRI["Transport interface"]
        SIM["Simulated device (tests, development)"]
    end
    subgraph Rust["Rust BLE bridge (src-tauri)"]
        BR["btleplug: scan, connect, subscribe,<br/>chunked and paced writes"]
    end
    OS["OS Bluetooth stack<br/>CoreBluetooth · WinRT · BlueZ"]
    TERM <--> CORE <--> TRI
    TRI --> SIM
    TRI <-->|Tauri commands and events| BR
    BR <--> OS
```

- **Rust bridge** (`crates/ble`, wrapped by `src-tauri/src/ble.rs`) only moves bytes. Commands: `ble_start_scan`,
  `ble_stop_scan`, `ble_connect`, `ble_disconnect`, `ble_write`. Events: `ble:device`,
  `ble:data`, `ble:disconnected`. Writes are split at the link's maximum write size and
  optionally paced; a lock prevents chunks of two messages from interleaving.
- **Core** (`src/core/`) has no Bluetooth or UI code and is unit-tested:
  - `protocol/framer.ts` rebuilds lines from notification chunks and decodes UTF-8 only
    once a full line is available (multi-byte characters can straddle chunks).
  - `protocol/codec.ts` encodes and decodes DashIO messages (`WHO`, `SLCTR`, `LOG`, ...).
  - `session/vocabulary.ts` tracks the service list, the device's current selection and
    the per-service command lists, and implements the learn-all sequence.
  - `session/session.ts` is the connection state machine (`idle`, `connecting`,
    `learning`, `ready`, `reconnecting`): handshake, learning, command execution,
    automatic reconnection. It emits `state`, `output`, `notice`, `traffic`, `device`, `text` (device
    `TEXT` messages it does not interpret), `unhandled` and `capabilities` events. It also keeps the
    messages nothing consumes in `unhandled` (`session/unhandled.ts`, `UnhandledStore`: per control ID, bounded, D-058). Device operations run one at a time through a queue.
  - `cli/parser.ts` parses input lines and computes tab completions; `cli/controller.ts`
    implements the `/` commands and turns session events into terminal lines. The UI
    only provides a `TerminalHost` (`print`, `clear`, `quit`).
  - `transport/` defines the byte-level `Transport` interface, its Tauri implementation
    and `SimulatedTransport`, an in-memory DashIO device that behaves like the Arduino
    firmware (command lists only on selection change, MTU-sized notification chunks,
    out-of-range simulation).
- **UI** (`src/ui/`) is Vue 3. `MainView.vue` owns the session and the tabs; `TerminalView.vue` creates the controller,
  implements `TerminalHost`, and renders the output pane, the prompt (which shows the
  device name and state) and a status header. `mode.ts` picks the transport: Bluetooth
  inside Tauri, the simulator in a plain browser, or whatever `?mode=` /
  `VITE_BLETERM_MODE` requests (`sim`, `bench`). `colors.ts` maps output colours. `MessagesView.vue` is the Messages tab.
  The BLE test bench (`src/spike/BleTestBench.vue`) is kept behind `mode=bench`.

### File upload

A second tab sends a file to the device with the device's file-receive protocol (messages
`CMDSFQ`, `CMDSFS`, `CMDSFB`, `CMDSFA`); the device asks for blocks and the app answers, with
active recovery from lost messages, optionally compressed with tamp (D-054). The session is shared by all tabs
(`MainView`), and one uploader serves the Upload tab, the Firmware tab (a `*.bin` image under the fixed name
`:OTA`, D-046) and the Layout tab (typed text as `/DashLayout_<version>.txt`, D-041).

- Device protocol, recovery behaviour, timing constants and the checks on a real device:
  [FILETRANSFER.md](FILETRANSFER.md).
- The screens, "Send again", file access per build and the manual checks per OS:
  [UPLOAD_UI.md](UPLOAD_UI.md).
- Why: D-033 to D-055 in [DECISIONS.md](DECISIONS.md).

### Web build (server-side Bluetooth)

The same front end also builds for the browser (`npm run build:web`, target `web`). Chrome
then shows the UI while `bleterm-server`, on a Linux box with the Bluetooth adapter, owns
BLE. The session and CLI still run in the page; only the transport changes, from Tauri
commands to a WebSocket (protocol in [PROTOCOL.md](PROTOCOL.md), decisions D-025 and
D-026). `src/platform/` holds what differs per target. One browser at a time owns the
device; a second one is asked whether to take it over (D-027). The server is described in
D-028 and its options in the README.

```mermaid
flowchart LR
    subgraph Chrome
      UI["Vue UI + Core"] --> WT["WebSocketTransport"]
    end
    subgraph Linux box
      SRV["bleterm-server<br/>(crates/server)"] --> BLE["BlueZ via bleterm-ble"]
    end
    WT <-->|"/ws"| SRV
    BLE <--> DEV["DashIO device"]
```

### Repository layout

```
docs/                 DESIGN.md (this file), DECISIONS.md (index and reasons), PROTOCOL.md (web wire
                      protocol), FILETRANSFER.md (file upload protocol, constants, hardware checks),
                      UPLOAD_UI.md (upload, firmware and layout screens, manual checks)
.github/workflows/    release.yml (draft release with installers and server, D-056)
src/                  Vue front end
  platform/           per-target pieces: Host, transport factory, file sources (webFiles, desktopFiles,
                      handleStore), desktop.ts (Tauri only)
  ui/                 MainView (tabs), TerminalView, UploadView, LayoutView, MessagesView, ActionMenu, UploadProgress,
                      mode selection, colours, formatting
  core/cli/           input parser, completion, history, terminal controller (+ tests)
  core/protocol/      codec + framer (+ tests)
  core/session/       session state machine, command vocabulary, unhandled-message store (+ tests)
  core/transport/     Transport interface; Tauri BLE, WebSocket (+ wire.ts) and simulated implementations
  core/persist/       last-device store (browser storage)
  core/transfer/      file upload: protocol messages, CRC-32, FileUploader, history, simulated receiver
  core/util/          event emitter, operation queue
  spike/              BLE test bench (mode=bench)
crates/ble/           bleterm-ble: the btleplug bridge, shared by the app and the server
crates/server/        bleterm-server: serves dist-web and /ws (ownership hub in hub.rs)
src-tauri/            Tauri app: commands and events over bleterm-ble
Cargo.toml            workspace root
```

## 7. Platform notes

| | macOS | Windows | Linux |
|---|---|---|---|
| BLE backend | CoreBluetooth | WinRT (Windows 10+) | BlueZ over D-Bus (no root needed) |
| Web view | WKWebView | WebView2 (bundled bootstrapper) | webkit2gtk |
| Permissions | `NSBluetoothAlwaysUsageDescription` in `src-tauri/Info.plist` | none | user access to BlueZ |
| Pairing | OS prompt for the passkey | OS prompt | needs a BlueZ agent or prior `bluetoothctl` pairing |
| Packages | `.app` / `.dmg` | `.msi` / NSIS `.exe` | AppImage / `.deb` |

**MTU.** bleterm does not choose the MTU. The OS Bluetooth stack negotiates the ATT MTU
with the device when connecting (the DashIO ESP32 library requests 185; the stack and
device settle on the smaller of their limits), and the Rust bridge reads the result after
service discovery. On macOS, CoreBluetooth exposes only the maximum write length, so
btleplug reports that plus the 3-byte ATT header. Writes are split at MTU − 3 bytes (at
least 20). The device's notifications are sized by the device; `/info` shows the largest
one received.

Releases are built by GitHub Actions for macOS (Apple Silicon), Windows and Linux (D-056). They are **not
signed** yet (no notarisation on macOS, no code signing on Windows); the Tauri bundler supports both. No Intel Mac
build.

## 8. Build plan

1. **Test build** — done on macOS (scan, connect, notifications, learn-all, 1024-byte
   UTF-8 writes). Pending: pairing, Windows and Linux.
2. **Core** — done: session state machine with 15-second auto-reconnect, vocabulary
   cache, command parser and completion, app commands, simulated device; unit-tested.
3. **Terminal UI** — done and tried against the simulator: output pane, prompt with
   history and tab completion, colour rendering, simulator mode. Pending: a session with
   the real device.
4. Persistence: last device and startup proposal — done (browser storage, D-030). `/log` was dropped.
5. Packaging for macOS (Apple Silicon), Windows and Linux — done by the release workflow (D-056). Pending: signing, an Intel Mac build.
6. Web build: build targets, WebSocket transport and `bleterm-server` with single-owner
   takeover — done (unit tests, in-process server tests; not yet run on Linux hardware).
   HTTP Basic authentication (D-029) and an Apache TLS recipe (README) — done. Later:
   systemd unit, headless pairing on Linux.
7. File upload (Upload, Firmware and Layout tabs, compression) — done (unit tests, simulated device with message
   loss, browser check in simulator mode). To check on hardware: see the end of FILETRANSFER.md and the manual
   checks in UPLOAD_UI.md.
8. Messages tab (unhandled messages per control ID, D-058) — done (unit tests; not tried with a real device).

## 9. Open items

- Pairing and encryption behaviour on each OS — deferred until a device with a passkey is
  available; the current test device does not use pairing.
- Windows and Linux test builds.
- DashIO colour names: the palette covers common names (red, green, blue, yellow, ...);
  to be checked against the names the firmware actually sends.
