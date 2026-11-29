# bleterm — File upload

The Upload tab sends one file to the device over the device's file-receive protocol. The same
code runs in the desktop app and in the web build. Decisions: [D-033 and D-034](DECISIONS.md).
Code: `src/core/transfer/`, `src/ui/UploadView.vue`.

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
  default and remembered. The Layout tab sends `U`.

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
- **size**, **offset**: decimal, in bytes of the decoded file.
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
    A->>D: CMDSFS target;token;U|T<window>-<size>;size;0xcrc32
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

## The Layout tab

The third tab sends text typed by the user as a file, with the same upload as the Upload tab:

- **Layout**: a text area, 7 rows high to begin with (the user can resize it), for base-64 text that may
  be spread over as many lines as the user likes. What is typed is **pre-processed and checked before
  anything is sent** (below). The field is not saved between runs.
- **Version**: a non-negative integer, written with the digits `0` to `9` and nothing else, at most 5
  of them (so 0 to 99999). Anything that is not such a digit (letters, a minus or plus sign, a dot, a
  space, digits of other scripts) is dropped as it is typed or pasted, and the field takes no sixth
  digit. It cannot be empty. The device expects a number, so the version is converted to an integer
  when the file name and the command are built: leading zeros are removed (`007` gives
  `/DashLayout_7.txt` and `dashio layout 7`, `000` gives `0`, `0100` gives `100`). The field keeps what
  was typed, and the hint under it shows the result (`Sent as /DashLayout_7.txt (leading zeros removed)`).
  On a phone or a tablet the field asks for the numeric keyboard.
- **Pre-processing.** On Send, the input becomes the contents of the file in three steps, and the upload
  starts only if all three succeed:
  1. each line has the spaces, tabs, carriage returns and double quotes at its start and its end
     removed, in any mix (so `  "QUJD"  ` gives `QUJD`, and `""QUJD""` too);
  2. the lines are joined, and every space, tab, carriage return and line feed that is left is removed
     (blank lines vanish, and spaces inside a line go too);
  3. the result must be standard base-64 (RFC 4648): only `A-Z a-z 0-9 + /`, padded with `=` to a
     multiple of 4 characters, with the padding only at the end (at most two `=`). It cannot be empty.
     The URL-safe alphabet (`-` and `_`) is not accepted, nor is unpadded text.

  The result is the text itself, in one line, and it becomes the file's contents as it is: **it is not
  decoded**. (`QUJD REVG` over two lines is sent as the 8 characters `QUJDREVG`, not as 6 bytes.) If a
  step fails, the user gets a message on the screen, in red under the Send button, and **nothing is
  sent**: for example `The layout is not valid base-64: line 2 has the character “-”, which is not a
  base-64 character. Nothing was sent.` A character that cannot be in base-64 is reported with its line
  number (counting blank lines); a bad padding or length is reported with the reason (`its length (3
  characters) is not a multiple of 4`). The message goes away as soon as the text or the version is
  changed. Under the text area a line shows the same check as the user types: `Valid base-64, 16
  characters.` or, in amber, `Not valid base-64 yet: …`.
- **Send** builds a file named `DashLayout_<version>.txt` from the text and uploads it as
  `/DashLayout_<version>.txt`. It is enabled when connected, the text is not empty, the version is valid
  and no upload runs. While one runs, the text and version are locked and an Abort button appears.
- **Reminder.** When a layout upload succeeds, a message under the progress panel says: "Layout uploaded.
  Don't forget to run `dashio layout <version>` in the terminal." The version is the one in the uploaded
  file's name, not whatever the field holds now. It stays until the next layout upload starts or the user
  presses Dismiss, and nothing else removes it: not progress, not an upload from the Upload tab, not
  switching tabs. A failed or cancelled upload shows no reminder. The command is a device command
  (`dashio` service, `layout` command, the version as argument), typed in the Terminal tab; the app does
  not run it.
- The progress panel under the form (the same component as on the Upload tab) shows the upload, and the
  tab label shows the percentage. If the other tab is uploading, the form says "Another upload is
  running."

**No second implementation of the protocol.** The tab only turns text into an `UploadFile`
(`src/core/transfer/layout.ts`, which knows nothing of messages) and calls the same
`FileUploader.start(file, target, { origin: "layout" })`. Starting, block answers, recovery from loss,
cancelling and reconnection are exactly those described above; the uploader is one object shared by the
tabs, so only one upload runs at a time, whichever tab started it. The `origin` is only a label that the
uploader carries in the job.

A layout upload is recorded in the history of the Upload tab, like any other (the Upload view listens to
the shared uploader, so it records it whichever tab started it). It has no Actions menu, because there
is no file to read again: to send it again, press Send on the Layout tab, whose text is still there.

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

## What the upload screen shows (D-053)

While an upload runs: the percentage and bytes, the speed (average with a 3 s time constant), "about m:ss
left", and "re-sent N", the bytes of the file that were handed to the link more than once (repeated requests,
re-sends after silence). The speed falls by itself when nothing comes in. In the history, each ended upload
shows its total time and its average speed (bytes the device held divided by the total time).

## Seeing the messages: `/raw on`

In the terminal, `/raw on` shows every message exchanged during an upload, in both directions and
unchanged, with one exception: the data of a block sent to the device is replaced by `<data>`, so
token and offset stay visible:

    14:08:03.120 tx ⇥ <id> ⇥ TEXT ⇥ CMDSFS ⇥ /fw.bin;1764168000000;U;40000;0x1c291ca3
    14:08:03.385 rx ⇥ <id> ⇥ TEXT ⇥ CMDSFB ⇥ 1764168000000;0;340
    14:08:03.391 tx ⇥ <id> ⇥ TEXT ⇥ CMDSFB ⇥ 1764168000000;0;<data>

Each line starts with the time of day, `HH:MM:SS.mmm` (24 hours, your own time zone, no date). The
time of a `tx` line is when the app **starts writing** the message: the message has left the queue
(messages are sent one at a time, so it may have waited behind others), but the line says nothing
about whether the device took it; a write that fails or times out shows an error line afterwards. The
time of an `rx` line is when the whole line has been received (a long message arrives in pieces).
The device's requests (`rx`, `<token>;<offset>;<max>`) and its statuses are shown whole. The
terminal keeps only the last 10,000 lines and an upload prints two lines per block, so switch
`/raw off` before a large upload if you want to keep earlier output. Decision D-035.

## The Upload tab

- **Source file**: a button opens the system's file dialog (see "Choosing and reading files"); the
  chosen name and size are shown next to it. Nothing is read until Send is pressed, when the file
  is read afresh from disk, so a file that changed in between is sent as it is now; if it cannot
  be read any more, the form says so and nothing starts.
- **Target name**: editable, validated as above, defaults to `/<file name>`.
- **Send** is enabled when connected (`ready`), a file and a valid target are set, and no upload
  runs. **Abort** (**Abort now** once it was pressed) appears next to it while one of this tab's uploads runs. The tab label shows the percentage, so progress is
  visible from the Terminal tab too.
- **Progress**: state, bytes, percentage, elapsed time, and the device's message on failure.
- **Device line**: the latest status the device reported (not shown while uploading), with a note
  when it is receiving another file, since starting a new upload resets that.
- **Uploads**: a scrolling list, newest first, of time, file name, target, size and status (Done,
  Failed with the message, Aborted, Interrupted for one a closed page left unfinished), kept in
  the browser's storage (200 entries), with a Clear button. File contents are never stored. Every
  entry that is not running has an **Actions** menu; its only item for now is **Send again**.

## The Firmware tab

The device installs a file uploaded under the name `:OTA` as new firmware. The Firmware tab is the
Upload tab with these differences, and nothing else:

- The file dialog only offers `*.bin` (desktop: a dialog filter; Chrome: `showOpenFilePicker` types
  with the "all files" option off; browsers without it: the `accept` of the plain file input, which is
  only a hint, so a name not ending in `.bin` is also refused with a message on screen).
- No target name field: the target is `:OTA`, shown as fixed text. `:OTA` is the one name that is
  accepted without starting with `/` (`validateUploadTarget`; user-typed names on the Upload tab still
  need the `/`, so `:OTA` cannot be sent from there).
- Its uploads are marked with `origin: "firmware"` and listed on this tab only ("Firmware uploads");
  the Upload tab lists the others. Both share one stored list (200 entries), and each Clear button
  forgets only its own entries. "Send again" works the same, and always sends as `:OTA`.
- The tab label shows the percentage while a firmware upload runs. One upload at a time as ever: the
  other tabs say "Another upload is running".
- The 16 MiB limit applies to firmware images too.
- **The image is checked** (`src/core/transfer/espImage.ts`) when it is chosen, and again on the bytes
  read at Send time (and for "Send again"). A file that fails is not sent, and the reason shows in red;
  a good one shows chip, project, version, build time and what was verified. The checks, in order:
  size of at least the 24-byte header; magic byte `0xE9` (a file starting with `0xFF` is recognised as a
  raw flash dump); 1 to 16 segments; the segments fit in the file (catches truncation); the checksum
  byte (`0xEF` XOR all segment data, at the last byte of a 16-byte block); the appended SHA-256, when the
  header says there is one (needs `crypto.subtle`, which a page served over plain http, other than
  localhost, does not have: then only the checksum is checked); and the application descriptor
  (`0xABCD5432`) at the start of the first segment, which tells an application from a bootloader or a
  partition table. Any ESP32-family chip id is accepted and shown; data after the image, such as a
  secure-boot signature block, is allowed and not verified. This shows that the file is a well-formed,
  undamaged ESP32 application image, not that it is the right firmware for the product.

### Send again

The **Actions ▾** menu of a past upload has one item, "Send again" (more will come), so sending a
file again takes two clicks. It sends the same file again, under the same target name:

1. The file is **read again from disk**, so a changed file goes as it is now. If its size is not
   what it was, a note says so (`fw.bin has changed since the last upload: it was 5000 bytes, it is
   now 8000 bytes.`); the new upload is recorded with the new size.
2. If the file **no longer exists** (removed, moved or renamed), nothing starts and a message under
   that entry says so, on the screen and not in a popup: `fw.bin no longer exists where it was (it
   was removed, moved or renamed). The upload was not started.` The same happens, with their own
   wording, when permission to read the file is refused or the file cannot be read.
3. The menu is available while connected and no upload runs (otherwise its button is disabled). It works for entries from earlier
   sessions too, because the history keeps how to find the file again (below).
4. In a browser that cannot reopen files by itself (see below), or for an entry made before this
   feature existed, "Send again" opens the file dialog instead, with the target name already filled
   in; the user chooses the file again and presses Send.

### Choosing and reading files

A page cannot read a file again from a plain `<input type="file">`: it never learns a path, and
Chrome refuses to read a file that changed after it was chosen. So each build uses a real file
access, behind one interface (`FileSource`, `src/core/transfer/fileSource.ts`), and the history
stores a reference (`FileRef`) next to each upload:

| Build | Dialog | Reference stored in the history | Read again with |
|---|---|---|---|
| Desktop app (macOS, Windows, Linux) | Tauri's dialog plugin (the system's own dialog) | the file's path | Tauri's fs plugin, by path |
| Web, in Chrome or Edge | `showOpenFilePicker` (File System Access API) | an id; the handle itself is in the browser's IndexedDB (`bleterm` database, `fileHandles` store) | `handle.getFile()`, which returns the file as it is now |
| Web, in a browser without that API (Firefox, Safari) | a plain file input | none | not possible: the user chooses the file again |

Details to know:

- **Desktop permissions.** The window may only use `dialog:allow-open`, `fs:allow-read-file`,
  `fs:allow-stat` and `fs:allow-exists` (`src-tauri/capabilities/default.json`), and there is no
  static fs scope: a file becomes readable because the user chose it in the dialog, which adds it
  to the fs scope, and `tauri-plugin-persisted-scope` keeps it readable after the app restarts.
  The app cannot read any other file. Registration order matters: dialog, fs, then persisted-scope.
- **The web build reads files on the browser's machine**, never the server's: the server only
  relays Bluetooth bytes.
- **After a restart, Chrome may ask again.** A stored handle can lose its permission; pressing
  Send again then shows Chrome's prompt, which is why the app asks for permission first thing in
  the click. If it is refused, the entry says so and the button can be pressed again.
- **Stored handles are tidied up**: when the Upload tab is created the app deletes the handles no
  history entry refers to, and Clear in the history deletes them all. If the browser's data is
  cleared the entry says that the browser no longer remembers the file, and the file is chosen again.
- **Privacy.** The history, in the browser's storage, now includes the full path of each file in
  the desktop app (never the contents), in addition to names and sizes. Clear removes it.
- **The page never learns a path in the web build**; it only gets a handle, a name and the contents.

The menu follows the usual menu-button pattern, so it works with the keyboard too: Enter, Space or
the Down arrow on the button opens it (Up opens it on the last item), the arrows, Home and End move
between items, Enter or Space picks one, Escape closes it and returns to the button, and clicking
elsewhere, scrolling or resizing closes it. The menu is positioned below the button, or above it
when there is no room, and is a reusable component (`src/ui/ActionMenu.vue`): a new entry is one
more item in the `ENTRY_ACTIONS` list of `UploadView.vue` and a case in `onEntryAction`.

## Manual checks before a release

The dialogs and the desktop file access belong to the operating system and the web view, and are not
tested automatically (the web logic is tested with fake handles and was checked in Chrome with real
handles from the page's private file system):

- Each desktop OS you ship (macOS, Windows, Linux): press "Choose file…", pick a file; its name and
  size appear and the target name is filled in. Cancel the dialog: nothing changes.
- Send again, on each OS: send a file; change it on disk (make it larger) and press Send again: the
  new size is sent and the change is noted. Rename or delete the file and press it again: the
  message appears under the entry and nothing starts. Quit and restart the app and press Send
  again on an old entry: the file is still readable (this exercises the persisted scope).
- Firmware tab, on each OS: the dialog shows only `*.bin` files; the target is `:OTA`; the list gets
  the entry and the Upload tab's list does not. Against a real device, first with a firmware image
  that is known to be good.
- Web in Chrome: the same, plus a reload, and after reopening the browser the permission prompt
  when pressing Send again.
- Against a real device: a small file, a file of several hundred KiB, a cancel in the middle, a
  device reset in the middle (the upload should fail or resume), and the device out of range for
  a few seconds.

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

- `sizeReceived` counts bytes of decoded data.
- `CMDSFA` with a token the device does not know, or while idle, is ignored.
- Throughput: each block is one request and one answer over BLE, with the existing pause between
  chunks of a message, so expect a few KiB per second; the pause (`chunkDelayMs` in the session
  options) can be tuned once measured.
