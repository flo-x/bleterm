<script setup lang="ts">
import { nextTick, onMounted, onUnmounted, ref, shallowRef, watch } from "vue";
import { FlagStore, COMPRESS_UPLOADS_KEY } from "../core/persist/flag";
import { Session } from "../core/session/session";
import { percent } from "./format";
import { LAYOUT_ORIGIN } from "../core/transfer/layout";
import { FIRMWARE_ORIGIN } from "../core/transfer/protocol";
import { UploadHistoryStore } from "../core/transfer/uploadHistory";
import { ACTIVE_UPLOAD_STATES, FileUploader, sessionLink } from "../core/transfer/uploader";
import type { Platform } from "../platform";
import TerminalView from "./TerminalView.vue";
import LayoutView from "./LayoutView.vue";
import UploadView from "./UploadView.vue";
import MessagesView from "./MessagesView.vue";

const props = defineProps<{ platform: Platform }>();

type Tab = "terminal" | "upload" | "firmware" | "layout" | "messages";
const TABS: Array<{ id: Tab; label: string }> = [
  { id: "terminal", label: "Terminal" },
  { id: "upload", label: "Upload" },
  { id: "firmware", label: "Firmware" },
  { id: "layout", label: "Layout" },
  { id: "messages", label: "Messages" },
];

/** The list of past uploads, shared by the Upload and Firmware tabs. */
const history = new UploadHistoryStore(props.platform.storage);

/** Whether uploads are compressed, one setting for the Upload and Firmware tabs, kept between runs. On by default. */
const compressSetting = props.platform.storage ? new FlagStore(props.platform.storage, COMPRESS_UPLOADS_KEY, true) : undefined;
const compress = ref(compressSetting?.load() ?? true);
watch(compress, (on) => compressSetting?.save(on));

const tab = ref<Tab>("terminal");
const session = shallowRef<Session | null>(null);
const uploader = shallowRef<FileUploader | null>(null);
/** The running upload: its percent and the tab that started it, shown on that tab so it is visible from the others. */
const uploading = ref<{ percent: number; tab: Tab } | null>(null);
const tabButtons = ref<HTMLButtonElement[]>([]);
let offJob: (() => void) | null = null;

function tabOf(origin: string | null): Tab {
  if (origin === LAYOUT_ORIGIN) return "layout";
  return origin === FIRMWARE_ORIGIN ? "firmware" : "upload";
}

onMounted(async () => {
  const created = await Session.create(props.platform.transport);
  const up = new FileUploader(sessionLink(created));
  offJob = up.events.on("job", (j) => {
    uploading.value = ACTIVE_UPLOAD_STATES.includes(j.state)
      ? { percent: percent(j.offset, j.size), tab: tabOf(j.origin) }
      : null;
  });
  session.value = created;
  uploader.value = up;
});

onUnmounted(() => {
  offJob?.();
  uploader.value?.dispose();
  session.value?.dispose();
});

function show(next: Tab, focus = false) {
  tab.value = next;
  if (focus) void nextTick(() => tabButtons.value[TABS.findIndex((t) => t.id === next)]?.focus());
}

/** Arrow keys, Home and End move between tabs, as for any tab list. */
function onTabKeydown(e: KeyboardEvent) {
  const index = TABS.findIndex((t) => t.id === tab.value);
  let next = index;
  if (e.key === "ArrowRight") next = (index + 1) % TABS.length;
  else if (e.key === "ArrowLeft") next = (index + TABS.length - 1) % TABS.length;
  else if (e.key === "Home") next = 0;
  else if (e.key === "End") next = TABS.length - 1;
  else return;
  e.preventDefault();
  show(TABS[next].id, true);
}
</script>

<template>
  <div v-if="session && uploader" class="shell">
    <div class="tabs" role="tablist" aria-label="Views" @keydown="onTabKeydown">
      <button
        v-for="t in TABS"
        :id="`tab-${t.id}`"
        :key="t.id"
        ref="tabButtons"
        type="button"
        role="tab"
        :aria-selected="tab === t.id"
        :aria-controls="`panel-${t.id}`"
        :tabindex="tab === t.id ? 0 : -1"
        :class="{ current: tab === t.id }"
        @click="show(t.id)"
      >
        {{ t.label }}
        <span v-if="uploading !== null && uploading.tab === t.id" class="badge">{{ uploading.percent }}%</span>
      </button>
    </div>

    <!-- v-show, not v-if: the terminal keeps its scrollback and keeps receiving device output while hidden. -->
    <div id="panel-terminal" v-show="tab === 'terminal'" class="panel" role="tabpanel" aria-labelledby="tab-terminal">
      <TerminalView
        :session="session"
        :active="tab === 'terminal'"
        :host="platform.host"
        :simulated="platform.mode === 'sim'"
        :last-device="platform.lastDevice"
        :storage="platform.storage"
      />
    </div>
    <div id="panel-upload" v-show="tab === 'upload'" class="panel" role="tabpanel" aria-labelledby="tab-upload">
      <UploadView
        :uploader="uploader"
        :session="session"
        :files="platform.files"
        :active="tab === 'upload'"
        kind="file"
        :history="history"
        v-model:compress="compress"
      />
    </div>
    <div id="panel-firmware" v-show="tab === 'firmware'" class="panel" role="tabpanel" aria-labelledby="tab-firmware">
      <UploadView
        :uploader="uploader"
        :session="session"
        :files="platform.files"
        :active="tab === 'firmware'"
        kind="firmware"
        :history="history"
        v-model:compress="compress"
      />
    </div>
    <div id="panel-layout" v-show="tab === 'layout'" class="panel" role="tabpanel" aria-labelledby="tab-layout">
      <LayoutView :uploader="uploader" :session="session" />
    </div>
    <div id="panel-messages" v-show="tab === 'messages'" class="panel" role="tabpanel" aria-labelledby="tab-messages">
      <MessagesView :session="session" />
    </div>
  </div>
</template>

<style scoped>
.shell {
  display: flex;
  flex-direction: column;
  height: 100vh;
  background: #0f1012;
}
.tabs {
  display: flex;
  gap: 2px;
  padding: 6px 12px 0;
  border-bottom: 1px solid #23262b;
}
.tabs button {
  border: 1px solid transparent;
  border-bottom: none;
  border-radius: 6px 6px 0 0;
  background: transparent;
  color: #8b949e;
  padding: 6px 14px;
}
.tabs button.current {
  background: #0f1012;
  border-color: #23262b;
  color: #e6e6e6;
  margin-bottom: -1px;
  border-bottom: 1px solid #0f1012;
}
.tabs button:focus-visible {
  outline: 2px solid #6cb6ff;
  outline-offset: -2px;
}
.badge {
  margin-left: 6px;
  padding: 0 6px;
  border-radius: 8px;
  background: #3b2f12;
  color: #e3b341;
  font-size: 11px;
}
.panel {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
}
</style>
