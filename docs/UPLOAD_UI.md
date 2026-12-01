# bleterm — Upload screens

What the user sees and does around a file upload, in the desktop app and in the web build (the same code).
The device protocol, the uploader's recovery behaviour and the constants are in [FILETRANSFER.md](FILETRANSFER.md);
the reasons for the choices are in [DECISIONS.md](DECISIONS.md) (D-034, D-038 to D-047, D-053, D-054, D-055).
Code: `src/ui/UploadView.vue`, `LayoutView.vue`, `UploadProgress.vue`, `src/core/transfer/`.

Three tabs start uploads: **Upload** (any file, under a name the user chooses), **Firmware** (a `*.bin` image,
always as `:OTA`) and **Layout** (typed text). They share one session and one uploader, so only one upload runs
at a time, whichever tab started it. Upload and Firmware share the "Compress (tamp)" box (FILETRANSFER.md,
"Compression"); it is shown only when the device accepts both compressed and plain files (`fileCompression`
capability, D-055).

## The Upload tab

- **Source file**: a button opens the system's file dialog (see "Choosing and reading files"); the
  chosen name and size are shown next to it. Nothing is read until Send is pressed, when the file
  is read afresh from disk, so a file that changed in between is sent as it is now; if it cannot
  be read any more, the form says so and nothing starts.
- **Target name**: editable, validated by the rules in FILETRANSFER.md ("Limits"), defaults to `/<file name>`.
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

## Send again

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
   sessions too, because the history keeps how to find the file again ("Choosing and reading files").
4. In a browser that cannot reopen files by itself (see "Choosing and reading files"), or for an entry made before this
   feature existed, "Send again" opens the file dialog instead, with the target name already filled
   in; the user chooses the file again and presses Send.

## Choosing and reading files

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
cancelling and reconnection are exactly those described in FILETRANSFER.md; the uploader is one object shared by the
tabs, so only one upload runs at a time, whichever tab started it. The `origin` is only a label that the
uploader carries in the job.

A layout upload is recorded in the history of the Upload tab, like any other (the Upload view listens to
the shared uploader, so it records it whichever tab started it). It has no Actions menu, because there
is no file to read again: to send it again, press Send on the Layout tab, whose text is still there.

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

