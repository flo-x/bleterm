# bleterm — File upload

An upload sends one file to the device over the device's file-receive protocol. The same
code runs in the desktop app and in the web build. Decisions: D-033, D-037, D-048 to D-055 in [DECISIONS.md](DECISIONS.md).
Code: `src/core/transfer/`. What the screens show and do (the Upload, Firmware and Layout tabs, "Send again",
file access, manual checks) is in [UPLOAD_UI.md](UPLOAD_UI.md).

## The device protocol

All messages are DashIO `TEXT` messages: `\t<Device_ID>\tTEXT\t<controlId>\t<payload>\n`. The
payload fields are separated by `;`. File data is base64 (standard alphabet, with padding).
The device drives the transfer: it asks for the data, the app answers.

| Control | Direction | Payload |
|---|---|---|
| `CMDSFQ` | app to device | no argument at all (not even an empty one): query the transfer status |
| `CMDSFQ` | device to app | `<status>;<token>;<device filename>;<size received>;<message>`, status one of `IDLE`, `ACTIVE`, `OK`, `ERROR`, `ABORTED`. Sent in answer to a query and by the device on its own at any time, in particular when a file is complete or on an error |
| `CMDSFS` | app to device | `<filename>;<token>;<compression>;<size>;<crc32>`: start (see "Compression" below). The device resets any reception in progress. Repeating it with the same token does nothing on the device except that it asks for a block again |
| `CMDSFB` | device to app | `<token>;<offset>;<max>`: wants the data at `offset`; `max` is the longest base64 text it accepts in the answer. The device repeats the request if no block arrives after some time |
| `CMDSFB` | app to device | `<token>;<offset>;<data base64>`: the block. The device ignores a block at an offset it is already past |
| `CMDSFA` | app to device | `<token>`: abort. No more blocks will be sent. The app may repeat it when block requests still arrive afterwards |

Compression (the third field of `CMDSFS`, right after the token):

- `U`: the bytes are the file as it is.
- `T<window>-<uncompressed size>`: the bytes are a [tamp](https://github.com/BrianPugh/tamp) stream (with
  tamp's own header; compressed with `literal` 8 and `extended` on) of a file that is `<uncompressed size>`
  bytes. `<window>` is the window in bits, 8 to 15 (the app uses 10, so the device needs a 1 KiB window
  buffer). More types may be added later; a device that does not know the field answers with an error status.
- `<size>` is always the number of bytes that are sent, so the offsets of `CMDSFB`, the "size received" of `CMDSFQ`
  and the progress all count transmitted bytes. `<crc32>` is the CRC of the file after decompression.
- The device decompresses the stream as it arrives, writes the file, and when all bytes are in checks that
  the decompressed length is `<uncompressed size>` and the CRC matches; otherwise it reports `ERROR`.
- The app compresses the whole file up front. If the result is not smaller, or compression fails, it sends `U`
  and says so on screen. The "Compress (tamp)" box of the Upload and Firmware tabs turns this off; it is on by
  default and remembered. The Layout tab has no box: it sends `U`, except to a device that accepts only compressed files (below).

The device's `fileCompression` capability (an array of the values above, in `FW_CAP`) decides what the app offers:
the box is shown only when a `T…` entry is listed together with `U`; with `U` only (or when the firmware reports
nothing) the box is hidden and files go as they are; with `T…` only the box is hidden and every file is compressed
(even one that gets larger), the Layout tab too, with the window of the entry (`T10` is 10 bits; a bare `T` means 10);
with neither (an empty list or unknown types) sending is disabled, with the reason shown.

Field formats:

- **token**: the start time of the upload in milliseconds, as a decimal string (`1764168000000`);
  one more than the previous token if the clock has not moved. It keeps two uploads of the same
  file apart.
- **filename**: the name on the device. It must start with `/`.
- **size**: decimal, the number of bytes that are sent (the compressed size when compressed, otherwise the size of the file).
- **offset**: decimal, a position in those bytes (in the sent stream, not in the file when it is compressed).
- **crc32**: the standard CRC-32 (zlib, PNG) of the whole file, as `0x` and eight lowercase hex
  digits (`0xcbf43926`).
- **max**: a count of base64 *characters*. The app sends `floor(max / 4) * 3` bytes, so that the
  encoded text never exceeds it. The smallest usable `max` is 4 (three bytes); below that the
  upload fails.

```mermaid
sequenceDiagram
    participant U as User
    participant A as App
    participant D as Device
    U->>A: Send (file, target name)
    A->>D: CMDSFS target;token;U or T<window>-<file size>;size sent;0xcrc32 of the file
    loop until the file is complete
        D->>A: CMDSFB token;offset;max
        A->>D: CMDSFB token;offset;base64 data
    end
    D->>A: CMDSFQ OK;token;name;size;message
    U->>A: Abort
    A->>D: CMDSFA token
    D->>A: CMDSFQ ABORTED;token;...
```

## What the app does

**The app is a stateless responder.** For every block request with the current token it cuts
the file at `offset` and answers. **Every request is answered with its block, even one for a block
that was already sent**; two rules below stop a transfer that is going nowhere.

**Repeated requests.** A request is a *repeat* when its offset is at or before the furthest offset
the device has asked for so far (any block already sent, not only the same one); a request beyond it
is a new block and starts the count again. After `maxRepeatedRequests` (10) repeats in a row the next
one aborts the upload: the app sends `CMDSFA`, answers that request with nothing, and shows "The
device asked for blocks that were already sent more than 10 times in a row (the last one at offset N).
The upload was aborted." Requests that are ignored (another token, beyond the end of the file) and
statuses do not count; the count also starts again after a reconnection, since the device then asks
for what it still needs.

**No request for 30 seconds.** Once the first block request has arrived, if no valid block request,
new or old, comes for `noRequestTimeoutMs` (30 s), the upload is aborted the same way ("The device sent
no block request for 30 s. The upload was aborted."). A status, even one showing progress, does not
restart this time; it does not run before the first request (the start retries govern that), while the
link is down, or while cancelling.

**Progress.** The device asks for offset N only once it has stored the first N bytes, so the
percentage is the highest requested offset divided by the file size. It never goes back when
the device repeats an older request, and it reaches 100% when the device reports `OK`. A
`sizeReceived` in an `ACTIVE` status is used only when it is larger.

**No polling.** As long as block requests keep arriving, the app never sends `CMDSFQ`.

**Lost messages.** Any message can be lost, in either direction: the device's request, our
block, a query, its answer, or the final `OK`. The device repeats its own requests, and the app
adds an independent safety net, a *quiet timer* that restarts at every block request (and at
every status that shows real progress). When it expires, the app climbs a ladder, one step per
expiry:

1. Send `CMDSFQ`. An `ACTIVE` answer carries `sizeReceived`, which is exactly the offset the
   device still needs, so the app sends the block at that offset at once (using the `max` of the
   last request it saw). That repairs a lost block and a lost request alike. If `sizeReceived`
   equals the file size, all data is in and the device is verifying, so the app only waits.
   `OK`, `ERROR`, `ABORTED` and `IDLE` answers end the upload accordingly; this also repairs a
   lost final `OK`.
2. If nothing helped by the next expiry: query again and re-send the last block sent. A
   duplicate is harmless because the device ignores blocks it is already past.
3. After `maxQuietRetries` such expiries, the next one fails the upload ("The device stopped
   responding") and tells the device to abort. With the default settings the 30 s rule above ends a
   silent transfer first, at the third expiry, so steps 1 and 2 happen at 10 s and 20 s and the
   message is the 30 s one; step 3 only matters if `noRequestTimeoutMs` is raised.

Before the first block request there is no `max` to answer with, so the app instead repeats the
start message (`CMDSFS`), which makes the device request a block again; after `startRetries`
repeats the upload fails ("The device did not respond").

**Statuses the device sends by itself** are always handled: `OK` completes, `ERROR` fails with
the device's message (which may contain `;`), `ABORTED` that the user did not ask for is an error,
`IDLE` while sending means the device lost the transfer (while starting it is ignored: the device
may not have processed the start yet). Statuses with another token only update the "Device:" line.

**Abort** (the button, on the Upload, Firmware and Layout tabs, shown on the tab of the running upload;
internally still `cancel`). `CMDSFA` is sent and the app waits for the device to confirm. If no final status
arrives within `quietTimeoutMs` it sends the abort again, up to `maxQuietRetries` times, then
marks the upload "Aborted; the device did not confirm". While it waits the button reads **Abort now**:
pressing it ends the upload at once as "Aborted; the device was not waited for" (`abortNow`; the device may still
hold the transfer, and block requests that arrive later still get the abort). Block requests that still arrive for
an aborted upload are answered with one more `CMDSFA`, at most once per `abortResendGapMs`.

**Link loss.** When the session loses the link, the upload pauses (no timer runs). If the session
reconnects, the app sends no query but repeats `CMDSFS` with the same token: a device that is still
receiving asks for a block again, and one that lost its state starts again from offset 0, which the
responder serves like any other request. If the session ends up disconnected, the upload fails.

**When the app does query.** Once when the Upload tab is shown and once after each (re)connection,
both only when no upload of ours is running (to show what the device is doing, for example that it
is receiving a file from someone else), and in the quiet ladder above.

## No argument

A `TEXT` message normally carries one argument after the control ID. The status query `CMDSFQ`
carries none, and a message with no argument differs on the wire from one with an empty argument:

    \t<id>\tTEXT\tCMDSFQ\n         no argument
    \t<id>\tTEXT\tCMDSFQ\t\n       one empty argument

In the code, `Session.sendText(controlId)` and `TransferLink.sendText(controlId)` send no argument
when the second parameter is left out, and `sendText(controlId, "")` sends an empty one. If the
device turns out to want another message without an argument, or in a different form, the change
is in `FileUploader`, where each message is sent: drop or change the payload there. From the
terminal, `/send TEXT CMDSFQ` sends no argument and `/send TEXT CMDSFQ ""` an empty one.

## Constants

### Timing, in `src/core/transfer/options.ts`

`DEFAULT_UPLOAD_OPTIONS` is the one place to tune. `FileUploader` takes an `UploadOptions`
object, so tests use their own. Changing the defaults means editing the file and rebuilding.

| Constant | Default | Meaning | Raise it when | Lower it when |
|---|---|---|---|---|
| `startTimeoutMs` | 5000 | After sending `CMDSFS`, how long to wait for the first block request before sending the start again. Also used after a reconnection | The device needs long to open the file (flash erase) | The link is quick and you want faster recovery of a lost start |
| `startRetries` | 3 | How many times the start is re-sent; the upload fails after that. Time to give up: `(startRetries + 1) * startTimeoutMs`, 20 s by default | The link is very lossy | A dead device should be reported sooner |
| `quietTimeoutMs` | 10000 | How long without a block request or progress before the ladder starts. Also the wait for the device to confirm an abort | The device pauses long between blocks (slow flash writes) and the extra queries are noise | Lost messages should be repaired sooner. Keep it above the longest normal gap between two requests, because a query is wasted when the device is merely slow, and a re-sent block costs bandwidth |
| `maxQuietRetries` | 3 | How many expiries are answered with a query (and from the second on a block re-send); the next one fails the upload. Total silence fails after `(maxQuietRetries + 1) * quietTimeoutMs`, 40 s by default | Brief outages should be survived | A dead device should be reported sooner |
| `maxRepeatedRequests` | 10 | Block requests in a row for a block that was already sent that are each answered; the next one aborts the upload | A device that legitimately asks again many times on a slow or lossy link | A looping device should be stopped sooner |
| `noRequestTimeoutMs` | 30000 | Without any block request (new or old) for this long, the upload is aborted. The quiet ladder runs inside this time (with the defaults: queries at 10 s and 20 s). Not restarted by statuses | The device is slow between blocks for long periods (very slow flash) | A dead device should be reported sooner. Note that lowering `quietTimeoutMs` (for example to 5 s) gives the ladder more rungs inside the 30 s |
| `abortResendGapMs` | 1000 | Block requests that arrive after an abort get another `CMDSFA`, but at most one per this time | A device that repeats requests quickly makes the aborts noisy | |

With the defaults a lost block or request costs 10 s (one `quietTimeoutMs`) to repair, unless the
device repeats its own request sooner.

### Limits, in the code

| Constant | Value | Where | Meaning |
|---|---|---|---|
| `MAX_UPLOAD_BYTES` | 16 MiB | `src/core/transfer/protocol.ts` | Largest file the app accepts: it is read into memory and checksummed before the start. A file chosen above this is refused with a message, and so is an empty file |
| `MAX_TARGET_BYTES` | 255 | `src/core/transfer/protocol.ts` | Longest target name in UTF-8 bytes; the device may still refuse a shorter one with `ERROR` |
| `UPLOAD_HISTORY_MAX` | 200 | `src/core/transfer/uploadHistory.ts` | Entries kept in the upload history |
| `UPLOAD_HISTORY_KEY` | `bleterm.uploads` | `src/core/transfer/uploadHistory.ts` | Browser storage key of the history |

The target name must start with `/`, have a file name after it, and contain no `;`, tab, CR or LF
(they would corrupt the payload). The default is `/` plus the chosen file's name, with those
characters and `/` and `\` replaced by `_`.

### The simulated device, in `src/core/transfer/simReceiver.ts`

`DEFAULT_RECEIVER_OPTIONS`, for tests and the simulator mode (`SimulatedTransport`'s
`fileTransfer` option): `blockMax` 340 (the `max` it requests, 255 bytes per block),
`repeatRequestMs` 3000 and `maxRepeats` 20 (like the firmware, it repeats its request and
eventually gives up with `ERROR`), `capacity` 1 MiB, `dropRate` 0 with a `seed` for a repeatable
choice of lost messages, `failAtOffset` and `stallAtOffset` for an error or silence midway, and
`delay` (none by default): tiers of random delay for each message the device sends. `SLOW_LINK_DELAY`
is 70% at once, 25% after 10 to 50 ms, 5% after 50 to 200 ms. Delays are drawn independently, so a
delayed message may be overtaken by a later one, and from a generator of their own, so that adding
them does not change which messages are lost.

The two 20%-loss tests of `uploader.test.ts` upload 5 MiB (some 20,000 blocks) with `SLOW_LINK_DELAY` (the first for three
seeds, with the device repeating its requests; the second with a device that never repeats them, which
needs `maxQuietRetries` 20 because over so many blocks the default ladder of four rungs is bound to meet a
loss that it fails to mend in time). Both run in virtual time: about 7 s and 5 s of real time.

## When a write does not finish

Every message to the device goes through one queue, one at a time. A BLE write with response waits
for the device's acknowledgement; a device that is busy (writing flash, for example) may never send
it. Without a limit that write blocked everything behind it: the upload's own retries and queries and
the user's commands, which never appeared in `/raw on`. Two limits now exist:

| Limit | Value | Where |
|---|---|---|
| One BLE write (one chunk) | 5 s | `WRITE_TIMEOUT` in `crates/ble/src/lib.rs`; frees the write lock and fails the write |
| One message | 10 s | `writeTimeoutMs` in `src/core/session/session.ts`; covers the other transports |

A failed write is an error for the caller: a typed command shows it on screen; the uploader ignores it
and its timers retry. A device that keeps asking for the same block while a write is stuck is bounded
by the repeated-request limit above (every request is answered, up to 10 in a row).

Block replies and status queries of an upload that has already ended are dropped from the write queue
when their turn comes (`skipIf`, D-052), so a stuck write cannot delay the abort or a typed command by the
backlog behind it. The start and the abort are never dropped.

### Writes that wait for "ready to send" on macOS (D-050, D-051)

On macOS a write without response waits until CoreBluetooth says it is ready to send. In practice that
signal sometimes never comes for minutes while the link works. The app uses a local copy of `btleplug`
(`vendor/btleplug`) that sends such a write anyway after 500 ms. To turn this off, start the app with
`BLETERM_BLIND_WRITE_FALLBACK=0`. Lines starting with `BLETERM-DIAG` in the terminal or in
`~/Library/Logs/BLEterm/ble-diag.log` show when it happens (`BLIND WRITE`, `STUCK`, `SLOW CALLBACK`). A write
that is not accepted within 500 ms is also reported on screen in amber (`Write not accepted after ...`).

## Confirmed, and still to verify on the real device

Confirmed with the firmware's author:

- A block sent at the offset the device reports in a status, without a fresh request, is accepted.
  The quiet ladder relies on this.
- `CMDSFQ` takes no argument at all (tested on the device): the line is
  `\t<Device_ID>\tTEXT\tCMDSFQ` and a newline, with nothing after the control ID, not even the tab
  of an empty argument. An earlier version sent an empty argument, which the device did not accept
  (D-037). A test checks the exact line. Whether other messages need the same treatment is still
  being tested; see "No argument" above.

Not yet checked on hardware:

- `sizeReceived` counts bytes of received data, that is of the sent stream: for a compressed upload the compressed bytes (assumed, as the offsets of `CMDSFB` are; not yet confirmed with the firmware author).
- `CMDSFA` with a token the device does not know, or while idle, is ignored.
- Throughput: each block is one request and one answer over BLE, with the existing pause between
  chunks of a message, so expect a few KiB per second; the pause (`chunkDelayMs` in the session
  options) can be tuned once measured.
