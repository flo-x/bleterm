<script setup lang="ts">
// Throwaway BLE test bench used to validate the platform risks before the real terminal UI exists.
import { computed, nextTick, onMounted, onUnmounted, reactive, ref } from "vue";
import { LineFramer } from "../core/protocol/framer";
import {
  asEventLog,
  asSelector,
  asWho,
  MAX_ARG_BYTES,
  msg,
  parseLine,
  sanitizeField,
  utf8Length,
} from "../core/protocol/codec";
import { COMMAND_CONTROL, OUTPUT_CONTROLS, SERVICE_CONTROL } from "../core/session/controls";
import { CommandVocabulary, learnAllCommandLists } from "../core/session/vocabulary";
import {
  DEFAULT_CHUNK_DELAY_MS,
  type DeviceSeen,
  type LinkInfo,
  type Transport,
  type Unlisten,
} from "../core/transport/types";

type LogKind = "tx" | "rx" | "evt" | "info" | "error" | "raw";
interface LogEntry {
  id: number;
  kind: LogKind;
  text: string;
  color?: string;
}

const { transport } = defineProps<{ transport: Transport }>();
const encoder = new TextEncoder();
const COMMAND_LIST_TIMEOUT_MS = 3000;

const devices = reactive(new Map<string, DeviceSeen>());
const scanning = ref(false);
const connecting = ref(false);
const link = ref<LinkInfo | null>(null);
const deviceId = ref("");

const vocab = reactive(new CommandVocabulary()) as CommandVocabulary;
const learning = ref(false);
const selectedService = ref("");
const selectedCommand = ref("");
const arg = ref("");

const chunkSize = ref<number | "">("");
const chunkDelayMs = ref(DEFAULT_CHUNK_DELAY_MS);
const longTestBytes = ref(1024);
const rawLine = ref("");
const showRaw = ref(false);

const log = ref<LogEntry[]>([]);
const logEl = ref<HTMLElement | null>(null);
let logSeq = 0;

const sortedDevices = computed(() =>
  [...devices.values()].sort((a, b) => (b.rssi ?? -999) - (a.rssi ?? -999)),
);
const currentCommands = computed(() => vocab.lists.get(selectedService.value) ?? []);
const argBytes = computed(() => utf8Length(sanitizeField(arg.value)));

function addLog(kind: LogKind, text: string, color?: string) {
  log.value.push({ id: logSeq++, kind, text, color });
  if (log.value.length > 5000) log.value.splice(0, log.value.length - 5000);
  nextTick(() => logEl.value?.scrollTo({ top: logEl.value.scrollHeight }));
}

const visible = (line: string) => line.replace(/\t/g, " ⇥ ").replace(/\n$/, "");

const framer = new LineFramer((n) => addLog("error", `Dropped ${n} bytes without a newline`));

function onData(bytes: Uint8Array) {
  if (showRaw.value) addLog("raw", `chunk ${bytes.length} B`);
  for (const line of framer.push(bytes)) handleLine(line);
}

function handleLine(line: string) {
  addLog("rx", visible(line));
  const m = parseLine(line);
  if (!m) return;

  const who = asWho(m);
  if (who) {
    deviceId.value = who.deviceId;
    addLog("info", `WHO: id=${who.deviceId} type=${who.deviceType} name=${who.deviceName} cfgRev=${who.configRev}`);
    return;
  }
  if (m.type === "CONNECT") {
    addLog("info", "CONNECT acknowledged");
    return;
  }
  const sel = asSelector(m);
  if (sel?.controlId === SERVICE_CONTROL) {
    vocab.applyServiceSelector(sel);
    if (!vocab.services.includes(selectedService.value)) {
      selectedService.value = vocab.selectedService ?? vocab.services[0] ?? "";
    }
    syncSelectedCommand();
    return;
  }
  if (sel?.controlId === COMMAND_CONTROL) {
    vocab.applyCommandSelector(sel);
    syncSelectedCommand();
    return;
  }
  const evt = asEventLog(m);
  if (evt && OUTPUT_CONTROLS.includes(evt.controlId)) {
    for (const entry of evt.entries) {
      for (const text of entry.lines) addLog("evt", text, entry.color || undefined);
    }
  }
}

async function send(text: string) {
  addLog("tx", visible(text));
  const report = await transport.write(encoder.encode(text), {
    chunkSize: chunkSize.value || undefined,
    chunkDelayMs: chunkDelayMs.value,
  });
  if (showRaw.value) {
    addLog("raw", `wrote ${report.bytes} B in ${report.chunks} × ${report.chunkSize} B, ${report.elapsedMs} ms`);
  }
}

async function guarded(action: () => Promise<void>) {
  try {
    await action();
  } catch (e) {
    addLog("error", String(e));
  }
}

const requireDeviceId = () => {
  if (!deviceId.value) throw new Error("No device ID yet: send WHO first");
  return deviceId.value;
};

function toggleScan() {
  guarded(async () => {
    if (scanning.value) {
      await transport.stopScan();
      scanning.value = false;
    } else {
      devices.clear();
      await transport.startScan();
      scanning.value = true;
      addLog("info", "Scanning for DashIO devices…");
    }
  });
}

function connect(id: string) {
  guarded(async () => {
    connecting.value = true;
    try {
      framer.reset();
      link.value = await transport.connect(id);
      scanning.value = false;
      const l = link.value;
      addLog(
        "info",
        `Connected to ${l.name || l.id}: MTU ${l.mtu}, max write ${l.maxWrite} B, ` +
          `${l.writeWithResponse ? "write with response" : "write without response"}; ${l.properties}`,
      );
    } finally {
      connecting.value = false;
    }
  });
}

function disconnect() {
  guarded(async () => {
    await transport.disconnect();
    resetSession();
    addLog("info", "Disconnected");
  });
}

function resetSession() {
  link.value = null;
  deviceId.value = "";
  vocab.clear();
}

const sendWho = () => guarded(() => send(msg.who()));
const sendConnect = () => guarded(() => send(msg.connect(requireDeviceId())));
const sendStatus = () => guarded(() => send(msg.status(requireDeviceId())));

function syncSelectedCommand() {
  const commands = currentCommands.value;
  if (!commands.includes(selectedCommand.value)) selectedCommand.value = commands[0] ?? "";
}

/** Sends the service selection without waiting for any reply. */
async function sendServiceSelection(service: string) {
  await send(msg.selector(requireDeviceId(), SERVICE_CONTROL, vocab.services.indexOf(service)));
}

/** The device only replies with a command list when the selection changes; `always` resends it anyway. */
async function selectService(service: string, always = false): Promise<string[]> {
  requireDeviceId();
  if (!vocab.services.includes(service)) throw new Error(`Unknown service "${service}"`);
  const waiting = vocab.waitForCommands(service, COMMAND_LIST_TIMEOUT_MS);
  waiting.catch(() => undefined);
  if (always || vocab.selectedService !== service) {
    vocab.markSelected(service);
    await sendServiceSelection(service);
  }
  return waiting;
}

function onServiceChange() {
  guarded(async () => {
    await selectService(selectedService.value);
    syncSelectedCommand();
  });
}

function learnAll() {
  guarded(async () => {
    learning.value = true;
    try {
      const started = performance.now();
      const result = await learnAllCommandLists(
        vocab,
        sendServiceSelection,
        COMMAND_LIST_TIMEOUT_MS,
        (service, r) =>
          r instanceof Error ? addLog("error", r.message) : addLog("info", `${service}: ${r.join(", ")}`),
      );
      const ms = Math.round(performance.now() - started);
      addLog(
        result.failed.length ? "error" : "info",
        `Learned ${result.learned.length} new list(s) in ${ms} ms; ` +
          `${vocab.lists.size}/${vocab.services.length} services known` +
          (result.failed.length ? `; no reply for: ${result.failed.join(", ")}` : ""),
      );
    } finally {
      learning.value = false;
    }
  });
}

function runCommand() {
  guarded(async () => {
    const id = requireDeviceId();
    const value = sanitizeField(arg.value);
    if (utf8Length(value) > MAX_ARG_BYTES) throw new Error(`Argument exceeds ${MAX_ARG_BYTES} bytes`);
    const commands = await selectService(selectedService.value, true);
    const cmdIndex = commands.indexOf(selectedCommand.value);
    if (cmdIndex < 0) throw new Error(`Unknown command ${selectedCommand.value}`);
    await send(msg.selector(id, COMMAND_CONTROL, cmdIndex));
    await send(msg.text(id, "CMDARG", value));
    await send(msg.button(id, "CMDRUN"));
  });
}

/** Builds a string of exactly `size` UTF-8 bytes with numbered blocks containing 2- and 3-byte characters. */
function testPattern(size: number): string {
  let out = "";
  let bytes = 0;
  for (let k = 0; ; k++) {
    const block = `|${String(k).padStart(4, "0")}é€abc`;
    const len = utf8Length(block);
    if (bytes + len > size) break;
    out += block;
    bytes += len;
  }
  return out + ".".repeat(size - bytes);
}

function sendLongArg() {
  guarded(async () => {
    const pattern = testPattern(longTestBytes.value);
    addLog("info", `CMDARG test: ${utf8Length(pattern)} B argument, chunk ${chunkSize.value || "max"} B, delay ${chunkDelayMs.value} ms`);
    await send(msg.text(requireDeviceId(), "CMDARG", pattern));
  });
}

function sendRaw() {
  guarded(async () => {
    let text = rawLine.value.replace(/\\t/g, "\t").replace(/\\n/g, "\n");
    if (!text.endsWith("\n")) text += "\n";
    await send(text);
  });
}

const unlisteners: Unlisten[] = [];
onMounted(async () => {
  unlisteners.push(
    await transport.onDevice((d) => devices.set(d.id, d)),
    await transport.onData(onData),
    await transport.onDisconnected((id) => {
      resetSession();
      addLog("error", `Link to ${id} dropped`);
    }),
  );
});
onUnmounted(() => unlisteners.forEach((u) => u()));
</script>

<template>
  <div class="bench">
    <aside>
      <section>
        <h2>Devices</h2>
        <button :disabled="!!link" @click="toggleScan">{{ scanning ? "Stop scan" : "Scan" }}</button>
        <ul class="devices">
          <li v-for="d in sortedDevices" :key="d.id">
            <div>
              <strong>{{ d.name || "(no name)" }}</strong>
              <small>{{ d.rssi ?? "?" }} dBm{{ d.dashioService ? " · DashIO service" : "" }}</small>
              <small class="mono">{{ d.id }}</small>
            </div>
            <button :disabled="!!link || connecting" @click="connect(d.id)">Connect</button>
          </li>
        </ul>
        <button v-if="link" @click="disconnect">Disconnect</button>
      </section>

      <section>
        <h2>Handshake</h2>
        <div class="row">
          <button :disabled="!link" @click="sendWho">WHO</button>
          <button :disabled="!link || !deviceId" @click="sendConnect">CONNECT</button>
          <button :disabled="!link || !deviceId" @click="sendStatus">STATUS</button>
        </div>
        <label>Device ID <input v-model="deviceId" class="mono" placeholder="from WHO reply" /></label>
      </section>

      <section>
        <h2>Command</h2>
        <label>Service
          <select v-model="selectedService" :disabled="!vocab.services.length || learning" @change="onServiceChange">
            <option v-for="s in vocab.services" :key="s" :value="s">{{ s }}</option>
          </select>
        </label>
        <label>Command
          <select v-model="selectedCommand" :disabled="!currentCommands.length">
            <option v-for="c in currentCommands" :key="c" :value="c">{{ c }}</option>
          </select>
        </label>
        <label>Argument <small :class="{ over: argBytes > MAX_ARG_BYTES }">{{ argBytes }}/{{ MAX_ARG_BYTES }} B</small>
          <input v-model="arg" @keydown.enter="runCommand" />
        </label>
        <div class="row">
          <button :disabled="!link || !vocab.services.length || learning" @click="runCommand">Run</button>
          <button :disabled="!link || !vocab.services.length || learning" @click="learnAll">
            {{ learning ? "Learning…" : "Learn all lists" }}
          </button>
        </div>
        <ul v-if="vocab.services.length" class="lists">
          <li v-for="(s, i) in vocab.services" :key="s">
            <span :class="{ current: i === vocab.selectedIndex }">{{ s }}</span>
            <small>{{ vocab.lists.get(s)?.join(", ") ?? "not learned" }}</small>
          </li>
        </ul>
      </section>

      <section>
        <h2>Write pacing</h2>
        <label>Chunk size (B, empty = max)
          <input v-model.number="chunkSize" type="number" min="1" :placeholder="String(link?.maxWrite ?? '')" />
        </label>
        <label>Delay between chunks (ms) <input v-model.number="chunkDelayMs" type="number" min="0" /></label>
        <label>Long CMDARG test (B) <input v-model.number="longTestBytes" type="number" min="1" /></label>
        <button :disabled="!link || !deviceId" @click="sendLongArg">Send long CMDARG</button>
      </section>

      <section>
        <h2>Raw</h2>
        <input v-model="rawLine" class="mono" placeholder="\tDEVICE_ID\tSTATUS" @keydown.enter="sendRaw" />
        <div class="row">
          <button :disabled="!link" @click="sendRaw">Send</button>
          <label class="inline"><input v-model="showRaw" type="checkbox" /> show chunks</label>
          <button @click="log = []">Clear log</button>
        </div>
      </section>
    </aside>

    <main ref="logEl" class="log">
      <div v-for="e in log" :key="e.id" :class="['line', e.kind]" :style="e.color ? { color: e.color } : undefined">
        <span class="tag">{{ e.kind }}</span>{{ e.text }}
      </div>
    </main>
  </div>
</template>

<style scoped>
.bench {
  display: grid;
  grid-template-columns: 340px 1fr;
  height: 100vh;
}
aside {
  overflow-y: auto;
  padding: 10px;
  border-right: 1px solid #333;
  background: #1b1d21;
}
section {
  margin-bottom: 14px;
}
h2 {
  font-size: 12px;
  text-transform: uppercase;
  letter-spacing: 0.08em;
  color: #8a93a3;
  margin: 0 0 6px;
}
label {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin: 6px 0;
  font-size: 12px;
  color: #b9c0cc;
}
label.inline {
  flex-direction: row;
  align-items: center;
  margin: 0;
}
.row {
  display: flex;
  gap: 6px;
  align-items: center;
  flex-wrap: wrap;
}
.devices {
  list-style: none;
  padding: 0;
  margin: 6px 0;
}
.devices li {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 6px;
  padding: 4px 0;
  border-bottom: 1px solid #2a2d33;
}
.devices div {
  display: flex;
  flex-direction: column;
  min-width: 0;
}
.lists {
  list-style: none;
  padding: 0;
  margin: 6px 0 0;
  font-size: 12px;
}
.lists li {
  display: flex;
  flex-direction: column;
  padding: 2px 0;
}
.lists .current {
  color: #7ee787;
}
small {
  color: #8a93a3;
  overflow: hidden;
  text-overflow: ellipsis;
}
small.over {
  color: #ff6b6b;
}
.mono,
.log {
  font-family: ui-monospace, "SF Mono", Menlo, Consolas, monospace;
}
.log {
  overflow-y: auto;
  padding: 8px 12px;
  font-size: 13px;
  background: #0f1012;
  white-space: pre-wrap;
  word-break: break-all;
}
.line .tag {
  display: inline-block;
  width: 44px;
  color: #555b66;
}
.line.tx {
  color: #6cb6ff;
}
.line.rx {
  color: #9aa3b2;
}
.line.evt {
  color: #e6e6e6;
}
.line.info {
  color: #7ee787;
}
.line.error {
  color: #ff6b6b;
}
.line.raw {
  color: #6e7681;
}
</style>
