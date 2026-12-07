<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from "vue";
import { TerminalController, type TerminalLine } from "../core/cli/controller";
import { History } from "../core/cli/history";
import { applyCompletion } from "../core/cli/parser";
import { FlagStore, RAW_TRAFFIC_KEY } from "../core/persist/flag";
import type { Session, SessionState } from "../core/session/session";
import type { LastDeviceStore } from "../core/persist/lastDevice";
import type { KeyValueStorage } from "../core/persist/storage";
import type { Host } from "../platform/host";
import { answerHint, parseAnswer } from "./confirm";
import { cssColor } from "./colors";

const props = defineProps<{
  /** The connection, shared with the other tabs; the owner of this view disposes it. */
  session: Session;
  /** Whether this tab is the one shown; the view stays mounted while hidden. */
  active: boolean;
  host: Host;
  simulated: boolean;
  /** Remembers the last device between runs; none when persistence does not apply. */
  lastDevice?: LastDeviceStore;
  /** Where the input history and the `/raw` setting are kept between runs; in memory only when absent. */
  storage?: KeyValueStorage;
}>();

const MAX_LINES = 10_000;

interface ShownLine extends TerminalLine {
  id: number;
  /** For input lines: the prompt shown when the line was typed. */
  prompt?: string;
}

const lines = ref<ShownLine[]>([]);
const input = ref("");
const state = ref<SessionState>("idle");
const deviceName = ref("");
const outputEl = ref<HTMLElement | null>(null);
const inputEl = ref<HTMLInputElement | null>(null);

const history = new History(undefined, props.storage);
let controller: TerminalController | null = null;
let offState: (() => void) | null = null;
let lineSeq = 0;

/** Set while the app waits for a typed yes/no answer; the next Enter answers it instead of running a command. */
const confirming = ref(false);
/** What an empty answer means for the question being asked. */
const confirmDefaultYes = ref(false);
let answerConfirm: ((yes: boolean) => void) | null = null;

const prompt = computed(() => {
  if (confirming.value) return `${answerHint(confirmDefaultYes.value)} ›`;
  switch (state.value) {
    case "ready":
      return `${deviceName.value} ›`;
    case "reconnecting":
      return `${deviceName.value} (reconnecting) ›`;
    case "connecting":
    case "learning":
      return "(connecting) ›";
    default:
      return "›";
  }
});

function isAtBottom(): boolean {
  const el = outputEl.value;
  return !el || el.scrollHeight - el.scrollTop - el.clientHeight < 24;
}

function print(line: TerminalLine) {
  const follow = isAtBottom();
  const shownPrompt = line.kind === "input" ? `${prompt.value} ` : undefined;
  lines.value.push({ ...line, prompt: shownPrompt, id: lineSeq++ });
  if (lines.value.length > MAX_LINES) lines.value.splice(0, lines.value.length - MAX_LINES);
  if (follow) nextTick(() => outputEl.value?.scrollTo({ top: outputEl.value.scrollHeight }));
}

function clear() {
  lines.value = [];
}

async function quit() {
  if (props.host.canQuit) await props.host.quit();
  else print({ kind: "info", text: "Close the browser tab to quit" });
}

function confirm(question: string, signal: AbortSignal, defaultYes = false): Promise<boolean> {
  if (answerConfirm) return Promise.resolve(false); // one question at a time
  return new Promise((resolve) => {
    const finish = (yes: boolean) => {
      signal.removeEventListener("abort", onAbort);
      answerConfirm = null;
      confirming.value = false;
      resolve(yes);
    };
    const onAbort = () => {
      if (!answerConfirm) return;
      print({ kind: "info", text: "(The question is no longer valid.)" });
      finish(false);
    };
    signal.addEventListener("abort", onAbort);
    print({ kind: "info", text: question });
    answerConfirm = finish;
    confirmDefaultYes.value = defaultYes;
    confirming.value = true;
  });
}

function caretToEnd() {
  nextTick(() => {
    const el = inputEl.value;
    if (el) el.selectionStart = el.selectionEnd = el.value.length;
  });
}

/** Synchronous on purpose: the echoed input line is printed right after, and `print` only follows when already at the bottom. */
function scrollToBottom() {
  const el = outputEl.value;
  if (el) el.scrollTop = el.scrollHeight;
}

function onKeydown(e: KeyboardEvent) {
  if (!controller) return;
  const el = e.target as HTMLInputElement;
  if (e.key === "Enter" && answerConfirm) {
    const line = input.value;
    input.value = "";
    scrollToBottom();
    print({ kind: "input", text: line });
    answerConfirm(parseAnswer(line, confirmDefaultYes.value));
  } else if (e.key === "Escape" && answerConfirm) {
    input.value = "";
    answerConfirm(false);
  } else if (e.key === "Enter") {
    const line = input.value;
    history.push(line);
    input.value = "";
    scrollToBottom();
    void controller.submit(line);
  } else if (e.key === "ArrowUp") {
    e.preventDefault();
    input.value = history.previous(input.value);
    caretToEnd();
  } else if (e.key === "ArrowDown") {
    e.preventDefault();
    input.value = history.next(input.value);
    caretToEnd();
  } else if (e.key === "Tab") {
    e.preventDefault();
    if (el.selectionStart !== el.value.length) return;
    const result = applyCompletion(el.value, controller.complete(el.value));
    input.value = result.line;
    if (result.options.length) print({ kind: "info", text: result.options.join("   ") });
  } else if (e.key === "Escape") {
    input.value = "";
  } else if ((e.key === "l" && e.ctrlKey) || (e.key === "k" && e.metaKey)) {
    e.preventDefault();
    clear();
  }
}

function focusInput() {
  if (!window.getSelection()?.toString()) inputEl.value?.focus();
}

onMounted(() => {
  props.host.attachUi({ confirm, notice: (text) => print({ kind: "error", text }) });
  const session = props.session;
  controller = new TerminalController(
    session,
    { print, clear, quit: () => void quit(), confirm, history },
    undefined,
    props.lastDevice,
    props.storage ? new FlagStore(props.storage, RAW_TRAFFIC_KEY) : undefined,
  );
  const sync = () => {
    state.value = session.state;
    deviceName.value = session.who?.deviceName || session.link?.name || deviceName.value;
  };
  sync();
  offState = session.events.on("state", sync);
  print({ kind: "info", text: "bleterm — type /help for commands, /scan to find devices" });
  if (props.simulated) {
    print({ kind: "info", text: "Simulator mode: no Bluetooth is used; /scan finds a simulated DashIO device" });
  }
  if (controller.showRaw) print({ kind: "info", text: "Raw traffic is shown, as last time; /raw off hides it" });
  inputEl.value?.focus();
  void controller.startup();
});

onUnmounted(() => {
  offState?.();
  controller?.dispose();
});

/** A hidden element loses its scroll position, so keep it across a tab switch. */
let savedScroll = 0;
let followed = true;
watch(
  () => props.active,
  (now) => {
    const el = outputEl.value;
    if (!now) {
      followed = isAtBottom();
      savedScroll = el?.scrollTop ?? 0;
      return;
    }
    void nextTick(() => {
      if (el) el.scrollTop = followed ? el.scrollHeight : savedScroll;
      inputEl.value?.focus();
    });
  },
  { flush: "pre" },
);
</script>

<template>
  <div class="terminal" @click="focusInput">
    <header>
      <span class="title">bleterm</span>
      <span v-if="simulated" class="badge">simulator</span>
      <span :class="['state', state]">{{ state }}</span>
    </header>
    <div ref="outputEl" class="screen">
      <div
        v-for="l in lines"
        :key="l.id"
        :class="['line', l.kind]"
        :style="l.kind === 'output' && cssColor(l.color) ? { color: cssColor(l.color) } : undefined"
      ><span v-if="l.prompt" class="label">{{ l.prompt }}</span>{{ l.text }}</div>
    </div>
    <div class="prompt">
      <span class="label">{{ prompt }}</span>
      <input
        ref="inputEl"
        v-model="input"
        spellcheck="false"
        autocomplete="off"
        autocapitalize="off"
        @keydown="onKeydown"
      />
    </div>
  </div>
</template>

<style scoped>
.terminal {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  background: #0f1012;
  font-family: ui-monospace, "SF Mono", Menlo, Consolas, monospace;
  font-size: 13px;
}
header {
  display: flex;
  gap: 10px;
  align-items: center;
  padding: 6px 12px;
  border-bottom: 1px solid #23262b;
  color: #8b949e;
  font-size: 12px;
}
.title {
  color: #c9d1d9;
  font-weight: 600;
}
.badge {
  padding: 0 6px;
  border-radius: 3px;
  background: #3b2f12;
  color: #e3b341;
}
.state {
  margin-left: auto;
}
.state.ready {
  color: #7ee787;
}
.state.reconnecting,
.state.connecting,
.state.learning {
  color: #e3b341;
}
.screen {
  flex: 1;
  overflow-y: auto;
  padding: 8px 12px;
  white-space: pre-wrap;
  word-break: break-word;
  line-height: 1.45;
}
/* A scroll bar that is always there and visible on the dark background (macOS hides its own while idle). */
.screen::-webkit-scrollbar {
  width: 12px;
}
.screen::-webkit-scrollbar-track {
  background: #16181c;
  border-left: 1px solid #23262b;
}
.screen::-webkit-scrollbar-thumb {
  background: #4a4f57;
  border-radius: 6px;
  border: 2px solid #16181c;
}
.screen::-webkit-scrollbar-thumb:hover {
  background: #6b727c;
}
.line.output {
  color: #e6e6e6;
}
.line.input {
  color: #e6e6e6;
}
.line.info {
  color: #8b949e;
}
.line.warn {
  color: #e3b341;
}
.line.error {
  color: #ff7b72;
}
.line.traffic {
  color: #545d68;
}
.prompt {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  border-top: 1px solid #23262b;
}
.label {
  color: #6cb6ff;
  white-space: nowrap;
}
.prompt input {
  flex: 1;
  border: none;
  outline: none;
  padding: 0;
  background: transparent;
  color: #e6e6e6;
  font: inherit;
  caret-color: #6cb6ff;
}
</style>
