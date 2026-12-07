# bleterm

A terminal-style client for ESP32 devices implemented on top of the [DashIO](https://dashio.io) protocol over Bluetooth Low Energy. It runs as a desktop app (Tauri 2, Vue 3 and TypeScript) for macOS, Windows and Linux, and as a web app: the same UI in a browser, with a small server (`bleterm-server`) that owns the Bluetooth adapter.

The application sends commands to the device and shows the output, uploads files, firmware, and DashIO dashboard layouts.

- Design: [docs/DESIGN.md](docs/DESIGN.md)
- Decision log: [docs/DECISIONS.md](docs/DECISIONS.md)

## Prerequisites

- Node.js 20+ and npm
- Rust (stable, via [rustup](https://rustup.rs))
- Platform requirements for Tauri: <https://tauri.app/start/prerequisites/>

## Development

```bash
npm install
npm test               # unit tests for the protocol core
npm run tauri dev      # run the app with hot reload
npm run tauri build    # release bundles for the current OS
```

On macOS, `npm run tauri build -- --bundles app` produces
`target/release/bundle/macos/bleterm.app` (the Cargo workspace is at the repository root, so
build output is in `target/`, not `src-tauri/target/`).

### Releases

Pushing a tag `v*` (after changing the version in `package.json`, `Cargo.toml` and `src-tauri/tauri.conf.json`) makes
GitHub Actions build a draft release with installers for macOS (Apple Silicon), Windows and Linux, and the server for
the same systems. The builds are not signed (D-056).

### Uploading a file

The Upload tab sends a file to the device: "Choose file…" opens the system's file dialog, the
target name can be edited, "Send" starts, and the list below keeps every upload with its size
and status, each with an Actions menu whose "Send again" item reads the file afresh from disk (a changed file
is sent as it is now; a removed one is reported and nothing starts). The "Compress (tamp)" box (on by default, shared with the Firmware tab) compresses the file before sending; the start message then says `T<window>-<uncompressed size>` instead of `U` (D-054). Details: the screens and what to check on each OS in [docs/UPLOAD_UI.md](docs/UPLOAD_UI.md), the device protocol, the timing constants and what to check on a real device in [docs/FILETRANSFER.md](docs/FILETRANSFER.md).

The **Firmware** tab uploads a new firmware image: the same form without the target name, which is fixed
to `:OTA` (the name that makes the device install the file as firmware), and the file dialog only offers `*.bin`
files. It has its own list of uploads, with the same Actions menu.

A fourth tab, **Layout**, sends base-64 text typed or pasted in a text area (cleaned of quotes, spaces and line breaks, and checked)
as the file `/DashLayout_<version>.txt` (version: a
non-negative integer of up to 5 digits, nothing else; leading zeros are removed, so `007` is sent as `7`), using the same upload as the Upload tab.

### Messages the app does not interpret

The **Messages** tab shows what the device sends on controls the app has no use for (the command, handshake,
firmware-capability and file-transfer messages are not included). It lists each control ID with the last message
received on it and when; clicking a control ID shows the messages kept for it, newest first. Each control keeps
the last 100 messages (`maxUnhandledPerControl`), the oldest being dropped first; "Clear" empties the lists, and a new
connection does too (D-058).

### The terminal

The output follows new lines while it is at the bottom; pressing Enter on a command scrolls it to the bottom first, so the
reply is always in view (D-057).

### Bluetooth write stalls on macOS

macOS sometimes stops reporting "ready to send" for writes without response. The app works around it with a
local copy of `btleplug` (`vendor/btleplug`, see `docs/DECISIONS.md` D-051): after 500 ms such a write is sent
anyway. Set `BLETERM_BLIND_WRITE_FALLBACK=0` to turn that off. Diagnostics (`BLETERM-DIAG` lines) go to
stderr and to `~/Library/Logs/BLEterm/ble-diag.log`.

### Without a device

`npm run dev` and opening <http://localhost:1420> runs the terminal in a browser against a
simulated DashIO device (services `sys`, `wifi`, `led`). Inside the app,
`VITE_BLETERM_MODE=sim npm run tauri dev` does the same; `VITE_BLETERM_MODE=bench` opens
the low-level BLE test bench.

## Web build and server (Chrome on a Linux box)

The same front end also runs in a browser, with Bluetooth on the machine that runs
`bleterm-server`:

```bash
npm run build:web                     # writes dist-web/
cargo run --release -p bleterm-server # serves dist-web/ and /ws on 127.0.0.1:8787
```

Options: `--bind <addr:port>`, `--static <dir>` (default `dist-web`), `--allow-origin <origin>`
(repeatable; the server's own origin is always allowed). `RUST_LOG=debug` for more logging.
For development, `npm run dev:web` serves the UI from Vite; it needs the server's address,
for example `?server=ws://127.0.0.1:8787/ws` added to the page URL together with
`--allow-origin http://localhost:1420` on the server.

- **One client at a time.** A second browser gets the question "device in use by another client
  (address, since time): take it over?" in its terminal. Answering `y` disconnects the other
  client; that page then stays unusable until it is reloaded.
- **Authentication.** Without credentials the server is open, which is acceptable only on
  localhost: it refuses to start on any other address unless authentication is configured or
  `--no-auth` is given. See below.
- On Linux the server needs BlueZ and, to build, `libdbus-1-dev` and `pkg-config`; the user
  running it needs access to BlueZ (see DESIGN.md, platform notes).

### Authentication (HTTP Basic)

One user, set when the server starts. It protects everything: the page, its files and
`/ws`. The browser asks for the credentials when the page loads and sends them again on the
WebSocket, so the UI has no login screen.

```bash
export BLETERM_AUTH_USER=alice
export BLETERM_AUTH_PASSWORD='a long passphrase'
cargo run --release -p bleterm-server
```

| Setting | Meaning |
|---|---|
| `--auth-user` / `BLETERM_AUTH_USER` | User name (no `:`) |
| `--auth-password` / `BLETERM_AUTH_PASSWORD` | Password. On the command line it shows up in `ps`; prefer the variable or the file |
| `--auth-password-file <path>` | File with the password (trailing newline ignored); the server warns if other users can read it |
| `--no-auth` | Serve without authentication on a non-local address, when something else protects the port |

Basic authentication sends the password with every request, so use it with TLS (below) or
on localhost. A failed attempt is logged with the client's address and answered after 0.3 s.
There is no lockout; pick a long password.

### Behind Apache httpd (TLS)

The server stays on `127.0.0.1`, Apache terminates TLS and forwards the page and the
WebSocket. Modules: `proxy`, `proxy_http`, `proxy_wstunnel`.

```apache
<VirtualHost *:443>
    ServerName bleterm.example.com
    SSLEngine on
    SSLCertificateFile    /etc/ssl/certs/bleterm.pem
    SSLCertificateKeyFile /etc/ssl/private/bleterm.key

    # Needed: the server compares the browser's Origin header with the Host header.
    ProxyPreserveHost On

    ProxyPass        /ws ws://127.0.0.1:8787/ws
    ProxyPass        /   http://127.0.0.1:8787/
    ProxyPassReverse /   http://127.0.0.1:8787/
</VirtualHost>
```

Apache forwards the browser's `Authorization` header, so the credentials configured on the
server are what the browser is asked for. If Apache does its own authentication
(`AuthType Basic`) with other credentials, have it set the server's credentials for the
backend instead: `RequestHeader set Authorization "Basic <base64 of user:password>"`.
Apache adds `X-Forwarded-For`, which the server shows to a second client as the address of the
first. Without `ProxyPreserveHost On`, pass `--allow-origin https://bleterm.example.com`
instead. This setup is untested here; the pieces it relies on (Basic authentication,
same-origin WebSocket, `Origin`/`Host` check) are tested against the server directly.
