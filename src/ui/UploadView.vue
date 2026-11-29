<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, shallowRef, watch } from "vue";
import type { Session } from "../core/session/session";
import type { FileRef, FileSource, LoadedFile, PickedFile, PickOptions } from "../core/transfer/fileSource";
import {
  FIRMWARE_ORIGIN,
  MAX_UPLOAD_BYTES,
  OTA_TARGET,
  defaultTarget,
  validateTarget,
  type FileStatus,
} from "../core/transfer/protocol";
import { checkEspImage, describeEspImage } from "../core/transfer/espImage";
import { LAYOUT_ORIGIN } from "../core/transfer/layout";
import { describeReadFailure, prepareRestart } from "../core/transfer/restart";
import type { UploadHistoryStore, UploadEntry, UploadStatus } from "../core/transfer/uploadHistory";
import type { FileUploader, UploadJob } from "../core/transfer/uploader";
import ActionMenu, { type MenuItem } from "./ActionMenu.vue";
import { averageRate, formatBytes, formatDuration, formatRate, percent } from "./format";
import UploadProgress from "./UploadProgress.vue";
import { useUploadState } from "./useUploadState";

const props = defineProps<{
  uploader: FileUploader;
  session: Session;
  /** Chooses files and reads them again later; differs per build. */
  files: FileSource;
  /** Whether this tab is the one shown; the view stays mounted while hidden. */
  active: boolean;
  /**
   * What this tab uploads: any file under a name of the user's choosing, or a firmware image
   * (a `*.bin` file, always sent as `:OTA`). Everything else is the same.
   */
  kind: "file" | "firmware";
  /** The list of past uploads; the two tabs share it and each shows its own part. */
  history: UploadHistoryStore;
  /** Whether the file is compressed before it is sent; the setting is shared by the two tabs. */
  compress: boolean;
}>();

const emit = defineEmits<{ "update:compress": [value: boolean] }>();

const history = props.history;
const firmware = props.kind === "firmware";
const PICK_OPTIONS: PickOptions | undefined = firmware
  ? { extensions: ["bin"], description: "Firmware image (*.bin)" }
  : undefined;

/** Whether an upload (a job or a history entry) belongs to this tab. */
function mine(origin: string | null | undefined): boolean {
  return (origin === FIRMWARE_ORIGIN) === firmware;
}

const entries = ref<UploadEntry[]>([]);

const { job, linkState, running, support } = useUploadState(props.uploader, props.session);
const deviceStatus = ref<FileStatus | null>(props.uploader.deviceStatus);

/** The file in the form; it holds functions, so it is not made deeply reactive. */
const picked = shallowRef<PickedFile | null>(null);
const target = ref("");
/** What went wrong choosing or starting, shown until the next attempt. */
const problem = ref("");
const note = ref("");
/** What went wrong sending a past upload again, shown under that entry, until the next attempt. */
const entryProblem = ref<{ id: string; text: string } | null>(null);
/** The entry whose file is being read for "send again". */
const restarting = ref<string | null>(null);

/** What checking the chosen firmware image found (firmware tab only). */
const image = ref<{ state: "checking" } | { state: "ok"; text: string } | { state: "bad"; text: string } | null>(null);

/** Reads the chosen file and checks that it is an ESP32 application image. */
async function inspect(file: PickedFile) {
  if (!firmware) return;
  image.value = { state: "checking" };
  let result: { state: "ok" | "bad"; text: string };
  try {
    const check = await checkEspImage((await file.read()).bytes);
    result = check.ok ? { state: "ok", text: describeEspImage(check.info) } : { state: "bad", text: check.problem };
  } catch (e) {
    result = { state: "bad", text: describeReadFailure(e, file.name) };
  }
  if (picked.value === file) image.value = result; // not if another file was chosen meanwhile
}

const targetError = computed(() => (picked.value && !firmware ? validateTarget(target.value) : null));
/** The box is shown when the device takes tamp and the file may also go as it is, so there is a choice. */
const showCompress = computed(() => support.value.tamp !== null && support.value.plain);
/** What an upload does: compress when the user wants it, or always when the device takes nothing else. */
const compressNow = computed(() => support.value.tamp !== null && (support.value.plain ? props.compress : true));
const canSend = computed(
  () =>
    linkState.value === "ready" &&
    support.value.usable &&
    picked.value !== null &&
    targetError.value === null &&
    !running.value &&
    (!firmware || image.value?.state === "ok"),
);
const canRestart = computed(() => linkState.value === "ready" && !running.value && restarting.value === null);
const ownJob = computed(() => (job.value && mine(job.value.origin) ? job.value : null));
const whyNot = computed(() => {
  if (running.value) return ownJob.value ? "" : "Another upload is running.";
  if (linkState.value !== "ready") return "Connect to a device first (Terminal tab).";
  if (!support.value.usable) return "The device accepts no compression this app can send, so files cannot be sent to it.";
  if (!picked.value) return firmware ? "Choose a firmware image to send." : "Choose a file to send.";
  return "";
});
const deviceNote = computed(() => {
  const s = deviceStatus.value;
  if (!s) return "";
  const parts = [`Device: ${s.status}`];
  if (s.filename) parts.push(s.filename);
  if (s.sizeReceived !== null && s.status === "ACTIVE") parts.push(`${formatBytes(s.sizeReceived)} received`);
  if (s.message) parts.push(s.message);
  return parts.join(" · ");
});
const otherTransfer = computed(
  () => !running.value && deviceStatus.value?.status === "ACTIVE" && deviceStatus.value.token !== job.value?.token,
);

function clearMessages() {
  problem.value = "";
  note.value = "";
  entryProblem.value = null;
}

function oversize(name: string, size: number): string {
  if (firmware && !/\.bin$/i.test(name)) return `${name} is not a firmware image: its name must end in .bin.`;
  if (size === 0) return `${name} is empty.`;
  if (size > MAX_UPLOAD_BYTES) return `${name} is ${formatBytes(size)}; the limit is ${formatBytes(MAX_UPLOAD_BYTES)}.`;
  return "";
}

/** Opens the system's file dialog (it must be called from a click). */
async function pick() {
  clearMessages();
  try {
    const chosen = await props.files.pick(PICK_OPTIONS);
    if (!chosen) return;
    const tooBig = oversize(chosen.name, chosen.size);
    if (tooBig) {
      problem.value = tooBig;
      return;
    }
    picked.value = chosen;
    target.value = firmware ? OTA_TARGET : defaultTarget(chosen.name);
    void inspect(chosen);
  } catch (e) {
    problem.value = describeReadFailure(e, "The file");
  }
}

/** The reference is recorded with the upload's history entry; `start` emits its first event at once. */
let pendingRef: FileRef | null = null;

async function startUpload(file: LoadedFile, targetName: string, ref: FileRef | null) {
  pendingRef = ref;
  try {
    await props.uploader.start({ name: file.name, bytes: file.bytes }, targetName, {
      ...(firmware ? { origin: FIRMWARE_ORIGIN } : {}),
      compress: compressNow.value,
      tampWindow: support.value.tamp?.window,
      allowPlain: support.value.plain,
    });
  } finally {
    pendingRef = null;
  }
}

async function send() {
  const chosen = picked.value;
  if (!chosen || !canSend.value) return;
  clearMessages();
  let file: LoadedFile;
  try {
    // Read now, not when the file was chosen, so that its current contents are sent.
    file = await chosen.read();
  } catch (e) {
    problem.value = describeReadFailure(e, chosen.name);
    return;
  }
  if (firmware) {
    // The file may have changed since it was chosen: what is about to be sent is what is checked.
    const check = await checkEspImage(file.bytes);
    if (!check.ok) {
      image.value = { state: "bad", text: check.problem };
      return;
    }
  }
  if (file.bytes.length !== chosen.size) {
    note.value = `${chosen.name} changed since it was chosen; sending its current contents.`;
    picked.value = { ...chosen, size: file.bytes.length };
  }
  try {
    await startUpload(file, firmware ? OTA_TARGET : target.value, chosen.ref);
  } catch (e) {
    problem.value = e instanceof Error ? e.message : String(e);
  }
}

/**
 * Sends the file of a past upload again, under the same target name. The file is read from disk
 * anew, so a changed file is sent as it is now; if it is gone, nothing starts and the entry says so.
 */
async function sendAgain(entry: UploadEntry) {
  if (!canRestart.value) return;
  clearMessages();
  restarting.value = entry.id;
  try {
    const plan = await prepareRestart(entry, props.files);
    if (plan.kind === "failed") {
      entryProblem.value = { id: entry.id, text: plan.message };
      return;
    }
    if (plan.kind === "choose") {
      // This browser cannot reopen files: let the user choose it again, with the target kept.
      note.value = plan.message;
      const chosen = await props.files.pick(PICK_OPTIONS);
      if (chosen) {
        picked.value = chosen;
        target.value = firmware ? OTA_TARGET : entry.target;
        void inspect(chosen);
      }
      return;
    }
    const { file, ref } = plan;
    const check = firmware ? await checkEspImage(file.bytes) : null;
    if (check && !check.ok) {
      entryProblem.value = { id: entry.id, text: `${file.name} is not a valid firmware image now: ${check.problem} Nothing was sent.` };
      return;
    }
    picked.value = { name: file.name, size: file.bytes.length, ref, read: () => props.files.read(ref) };
    target.value = firmware ? OTA_TARGET : entry.target;
    if (check?.ok) image.value = { state: "ok", text: describeEspImage(check.info) };
    note.value = plan.note;
    try {
      await startUpload(file, firmware ? OTA_TARGET : entry.target, ref);
    } catch (e) {
      entryProblem.value = { id: entry.id, text: e instanceof Error ? e.message : String(e) };
    }
  } catch (e) {
    entryProblem.value = { id: entry.id, text: describeReadFailure(e, entry.fileName) };
  } finally {
    restarting.value = null;
  }
}

/** The menu of a finished upload; more entries will be added here. */
const ENTRY_ACTIONS: MenuItem[] = [{ id: "send-again", label: "Send again" }];

function onEntryAction(entry: UploadEntry, action: string) {
  if (action === "send-again") void sendAgain(entry);
}

/** The first press tells the device and waits for its answer; a second one stops waiting. */
function abort() {
  if (job.value?.state === "cancelling") props.uploader.abortNow();
  else props.uploader.cancel();
}

function clearHistory() {
  history.clear((e) => mine(e.origin));
  void props.files.retain(referencedFiles());
  refresh();
}

/** The files that any entry of the shared list can still send again. */
function referencedFiles(): FileRef[] {
  return history.list().flatMap((e) => (e.fileRef ? [e.fileRef] : []));
}

function refresh() {
  entries.value = history.list(running.value ? job.value?.token : undefined).filter((e) => mine(e.origin));
}

const recorded = new Map<string, UploadStatus>();

/** Writes an upload into the history when it starts and when its status changes, not on every progress step. */
function record(j: UploadJob) {
  if (!mine(j.origin)) return;
  const status: UploadStatus =
    j.state === "ok" ? "ok" : j.state === "error" ? "error" : j.state === "cancelled" ? "cancelled" : "sending";
  const previous = recorded.get(j.token);
  if (previous === undefined) {
    history.add({
      id: j.token,
      time: j.startedAt,
      fileName: j.fileName,
      target: j.target,
      size: j.originalSize,
      ...(j.compression.kind === "tamp" ? { compressedSize: j.size } : {}),
      status,
      message: j.message,
      ...(pendingRef ? { fileRef: pendingRef } : {}),
      ...(j.origin ? { origin: j.origin } : {}),
    });
  } else if (previous !== status) {
    history.update(j.token, {
      status,
      message: j.message,
      ...(j.finishedAt !== null ? { durationMs: j.finishedAt - j.startedAt, transferred: j.offset } : {}),
    });
  } else {
    return;
  }
  recorded.set(j.token, status);
}

const offs: Array<() => void> = [];

onMounted(() => {
  refresh();
  // Stored file handles of uploads that are no longer in the history are not needed any more.
  void props.files.retain(referencedFiles());
  offs.push(
    props.uploader.events.on("job", (j) => {
      record(j);
      refresh();
    }),
    props.uploader.events.on("deviceStatus", (s) => (deviceStatus.value = s)),
  );
  if (props.active) void props.uploader.queryStatus();
});

onUnmounted(() => {
  offs.forEach((off) => off());
});

// Showing the tab is the moment to learn what the device is doing (this does nothing during an upload).
watch(
  () => props.active,
  (active) => {
    if (active) void props.uploader.queryStatus();
  },
);

const STATUS_TEXT: Record<UploadStatus, string> = {
  sending: "Sending",
  ok: "Done",
  error: "Failed",
  cancelled: "Aborted",
  interrupted: "Interrupted",
};

function when(ms: number): string {
  return new Date(ms).toLocaleString();
}
</script>

<template>
  <section class="upload" :aria-label="firmware ? 'Firmware upload' : 'File upload'">
    <form class="form" @submit.prevent="send">
      <div class="row">
        <span class="label">{{ firmware ? "Firmware image" : "Source file" }}</span>
        <button type="button" :disabled="running" @click="pick">{{ firmware ? "Choose firmware…" : "Choose file…" }}</button>
        <span class="filename" data-testid="source-name">
          <template v-if="picked">{{ picked.name }} <span class="dim">({{ formatBytes(picked.size) }})</span></template>
          <span v-else class="dim">{{ firmware ? "No firmware image chosen" : "No file chosen" }}</span>
        </span>
      </div>

      <div v-if="firmware && image" class="image" :class="image.state" role="status" data-testid="image-check">
        <template v-if="image.state === 'checking'">Checking the image…</template>
        <template v-else-if="image.state === 'ok'">✓ {{ image.text }}</template>
        <template v-else>✗ {{ image.text }}</template>
      </div>

      <div v-if="firmware" class="row">
        <span class="label">Target name</span>
        <span class="target-fixed" data-testid="target-fixed">{{ OTA_TARGET }}</span>
        <span class="dim">fixed: the device installs the file as new firmware</span>
      </div>

      <div v-if="!firmware" class="row">
        <label class="label" for="target">Target name</label>
        <input
          id="target"
          v-model="target"
          class="target"
          :disabled="running || !picked"
          spellcheck="false"
          autocomplete="off"
          aria-describedby="target-help"
        />
      </div>
      <div v-if="!firmware" id="target-help" class="help" :class="{ bad: targetError }" role="status">
        {{ targetError || "The file name on the device; it must start with /." }}
      </div>

      <div class="row actions">
        <button type="submit" class="primary" :disabled="!canSend">Send</button>
        <label v-if="showCompress" class="compress">
          <input
            type="checkbox"
            :checked="compress"
            :disabled="running"
            data-testid="compress"
            @change="emit('update:compress', ($event.target as HTMLInputElement).checked)"
          />
          Compress (tamp)
        </label>
        <button v-if="running && ownJob" type="button" data-testid="abort" @click="abort">
          {{ ownJob.state === "cancelling" ? "Abort now" : "Abort" }}
        </button>
        <span v-if="whyNot" class="dim">{{ whyNot }}</span>
      </div>
      <div v-if="problem" class="problem" role="alert">{{ problem }}</div>
      <div v-if="note" class="note" role="status">{{ note }}</div>
    </form>

    <UploadProgress v-if="ownJob" :job="ownJob" />

    <div v-if="deviceNote && !running" class="device" aria-live="polite">{{ deviceNote }}</div>
    <div v-if="otherTransfer" class="note" role="status">
      The device is receiving another file; sending a new one resets that transfer.
    </div>

    <div class="history-head">
      <h2>{{ firmware ? "Firmware uploads" : "Uploads" }}</h2>
      <button type="button" :disabled="entries.length === 0 || running" @click="clearHistory">Clear</button>
    </div>
    <ol class="history" :aria-label="firmware ? 'Firmware upload history' : 'Upload history'">
      <li v-if="entries.length === 0" class="empty dim">No {{ firmware ? "firmware " : "" }}uploads yet.</li>
      <li v-for="e in entries" :key="e.id" class="entry">
        <span class="status" :class="e.status">{{ STATUS_TEXT[e.status] }}</span>
        <span class="what">{{ e.fileName }} <span class="dim">→ {{ e.target }}</span></span>
        <span class="dim size">{{ formatBytes(e.size) }}</span>
        <span class="dim when">{{ when(e.time) }}</span>
        <ActionMenu
          v-if="e.status !== 'sending' && (e.fileRef || e.origin !== LAYOUT_ORIGIN)"
          :label="restarting === e.id ? 'Reading…' : 'Actions'"
          :accessible-name="`Actions for ${e.fileName} (${e.target})`"
          :items="ENTRY_ACTIONS"
          :disabled="!canRestart"
          @select="onEntryAction(e, $event)"
        />
        <span v-else />
        <span v-if="e.durationMs !== undefined" class="dim stats">
          {{ formatDuration(e.durationMs) }}
          <template v-if="averageRate(e.transferred ?? 0, e.durationMs) !== null">
            · average {{ formatRate(averageRate(e.transferred ?? 0, e.durationMs)!) }}
          </template>
        </span>
        <span v-if="e.compressedSize !== undefined" class="dim stats">
          compressed to {{ formatBytes(e.compressedSize) }} ({{ percent(e.compressedSize, e.size) }}%)
        </span>
        <span v-if="e.message" class="message">{{ e.message }}</span>
        <span v-if="entryProblem?.id === e.id" class="message again-problem" role="alert">{{ entryProblem.text }}</span>
      </li>
    </ol>
  </section>
</template>

<style scoped>
.upload {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  padding: 14px 16px;
  gap: 8px;
  background: #0f1012;
  font-size: 13px;
}
.form {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.row {
  display: flex;
  align-items: center;
  gap: 10px;
}
.label {
  width: 110px;
  flex: none;
  color: #8b949e;
}
.filename {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.target {
  flex: 1;
  min-width: 0;
  font-family: ui-monospace, "SF Mono", Menlo, Consolas, monospace;
}
.image {
  margin-left: 120px;
  font-size: 12px;
}
.image.ok {
  color: #7ee787;
}
.image.bad {
  color: #ff7b72;
}
.image.checking {
  color: #8b949e;
}
.target-fixed {
  font-family: ui-monospace, "SF Mono", Menlo, Consolas, monospace;
}
.help {
  margin-left: 120px;
  color: #8b949e;
  font-size: 12px;
}
.help.bad,
.problem {
  color: #ff7b72;
}
.note {
  color: #e3b341;
}
.dim {
  color: #8b949e;
}
.actions {
  margin-left: 120px;
}
.compress {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: #c9d1d9;
  font-size: 13px;
}
.primary {
  background: #1f6feb;
  border-color: #1f6feb;
  color: #fff;
}
.primary:disabled {
  background: #26292f;
  border-color: #3a3f47;
  color: inherit;
}
.device {
  color: #8b949e;
  font-size: 12px;
}
.history-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-top: 6px;
  border-top: 1px solid #23262b;
  padding-top: 10px;
}
h2 {
  margin: 0;
  font-size: 13px;
  font-weight: 600;
  color: #c9d1d9;
}
.history {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  margin: 0;
  padding: 0;
  list-style: none;
}
/* Same always-visible scroll bar as the terminal. */
.history::-webkit-scrollbar {
  width: 12px;
}
.history::-webkit-scrollbar-track {
  background: #16181c;
  border-left: 1px solid #23262b;
}
.history::-webkit-scrollbar-thumb {
  background: #4a4f57;
  border-radius: 6px;
  border: 2px solid #16181c;
}
.history::-webkit-scrollbar-thumb:hover {
  background: #6b727c;
}
.entry {
  display: grid;
  grid-template-columns: 90px 1fr 80px 170px 100px;
  align-items: center;
  gap: 4px 10px;
  padding: 6px 4px;
  border-bottom: 1px solid #1b1e23;
}
.what {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.stats {
  grid-column: 2 / -1;
  font-size: 12px;
}
.message {
  grid-column: 2 / -1;
  color: #ff7b72;
  font-size: 12px;
}
.again-problem {
  color: #e3b341;
}
.status.ok {
  color: #7ee787;
}
.status.error {
  color: #ff7b72;
}
.status.sending,
.status.interrupted {
  color: #e3b341;
}
.status.cancelled {
  color: #8b949e;
}
.empty {
  padding: 8px 4px;
}
</style>
