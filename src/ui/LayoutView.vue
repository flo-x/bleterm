<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from "vue";
import type { Session } from "../core/session/session";
import {
  LAYOUT_ORIGIN,
  LAYOUT_VERSION_MAX,
  layoutFile,
  layoutTarget,
  nextReminder,
  normalizeLayoutVersion,
  prepareLayout,
  sanitizeLayoutVersion,
  validateLayoutVersion,
} from "../core/transfer/layout";
import type { FileUploader } from "../core/transfer/uploader";
import UploadProgress from "./UploadProgress.vue";
import { useUploadState } from "./useUploadState";

/**
 * Sends the text typed here as the file `/DashLayout_<version>.txt`. It builds the file and hands it
 * to the one uploader the whole app shares, so it uses the upload protocol of the Upload tab as it is,
 * and its uploads appear in that tab's history.
 */
const props = defineProps<{ uploader: FileUploader; session: Session }>();

const { job, linkState, running, support } = useUploadState(props.uploader, props.session);

const text = ref("");
const version = ref("");
/** What went wrong starting the upload, shown until the next attempt. */
const problem = ref("");
/**
 * The command to run in the terminal once a layout upload has succeeded. It stays until the next layout
 * upload starts or the user dismisses it, whatever else is uploaded meanwhile, so that it is not missed.
 */
const reminder = ref<string | null>(null);

const offs: Array<() => void> = [];
onMounted(() => {
  offs.push(
    props.uploader.events.on("job", (j) => {
      reminder.value = nextReminder(reminder.value, j);
    }),
  );
});
onUnmounted(() => offs.forEach((off) => off()));

// A message about an earlier attempt is out of date as soon as the user changes what is to be sent.
watch([text, version], () => (problem.value = ""));

/** What the typed text becomes (see `prepareLayout`), or null while there is none. */
const prepared = computed(() => (text.value === "" ? null : prepareLayout(text.value)));

const versionProblem = computed(() => (version.value === "" ? null : validateLayoutVersion(version.value)));
const target = computed(() => (validateLayoutVersion(version.value) === null ? layoutTarget(version.value) : ""));
const canSend = computed(
  () => linkState.value === "ready" && support.value.usable && text.value !== "" && target.value !== "" && !running.value,
);
const whyNot = computed(() => {
  if (running.value) return job.value?.origin === LAYOUT_ORIGIN ? "" : "Another upload is running.";
  if (linkState.value !== "ready") return "Connect to a device first (Terminal tab).";
  if (!support.value.usable) return "The device accepts no compression this app can send, so files cannot be sent to it.";
  if (text.value === "") return "Enter the layout.";
  if (version.value === "") return "Enter the layout version.";
  return "";
});
/** The progress of a layout upload; an upload from the other tab is shown there. */
const layoutJob = computed(() => (job.value && job.value.origin === LAYOUT_ORIGIN ? job.value : null));

/** Keeps only the digits, also when text is pasted. */
function onVersionInput(event: Event) {
  const input = event.target as HTMLInputElement;
  const clean = sanitizeLayoutVersion(input.value);
  if (clean !== input.value) input.value = clean;
  version.value = clean;
}

async function send() {
  if (!canSend.value) return;
  problem.value = "";
  // The check comes first, and nothing is sent unless it passes.
  const result = prepareLayout(text.value);
  if (!result.ok) {
    problem.value = `The layout is not valid base-64: ${result.problem}. Nothing was sent.`;
    return;
  }
  try {
    await props.uploader.start(layoutFile(result.value, version.value), target.value, {
      origin: LAYOUT_ORIGIN,
      // Sent as it is, unless the device takes nothing else than tamp.
      compress: !support.value.plain,
      tampWindow: support.value.tamp?.window,
      allowPlain: support.value.plain,
    });
  } catch (e) {
    problem.value = e instanceof Error ? e.message : String(e);
  }
}

/** The first press tells the device and waits for its answer; a second one stops waiting. */
function abort() {
  if (job.value?.state === "cancelling") props.uploader.abortNow();
  else props.uploader.cancel();
}
</script>

<template>
  <section class="layout" aria-label="Layout">
    <form class="form" @submit.prevent="send">
      <label class="label" for="layout-text">Layout</label>
      <textarea
        id="layout-text"
        v-model="text"
        class="text"
        rows="7"
        spellcheck="false"
        autocomplete="off"
        autocapitalize="off"
        :disabled="running"
        placeholder="Paste the layout here: base-64 text, in as many lines as you like"
        aria-describedby="layout-text-help"
      />
      <div v-if="prepared" id="layout-text-help" class="help" :class="{ warn: !prepared.ok }" role="status">
        {{
          prepared.ok
            ? `Valid base-64, ${prepared.value.length} characters.`
            : `Not valid base-64 yet: ${prepared.problem}.`
        }}
      </div>
      <div v-else id="layout-text-help" class="help">
        Each line is stripped of spaces and double quotes at its ends, the lines are joined, and the result
        must be base-64.
      </div>

      <div class="row">
        <label class="label" for="layout-version">Version</label>
        <input
          id="layout-version"
          class="version"
          type="text"
          :value="version"
          :maxlength="LAYOUT_VERSION_MAX"
          inputmode="numeric"
          spellcheck="false"
          autocomplete="off"
          autocapitalize="off"
          :disabled="running"
          aria-describedby="layout-version-help"
          @input="onVersionInput"
        />
        <span id="layout-version-help" class="help" :class="{ bad: versionProblem }" role="status">
          {{
            versionProblem ||
            (target
              ? `Sent as ${target}${normalizeLayoutVersion(version) !== version ? " (leading zeros removed)" : ""}`
              : `A non-negative integer, up to ${LAYOUT_VERSION_MAX} digits`)
          }}
        </span>
      </div>

      <div class="row actions">
        <button type="submit" class="primary" :disabled="!canSend">Send</button>
        <button v-if="running && layoutJob" type="button" data-testid="abort" @click="abort">
          {{ layoutJob.state === "cancelling" ? "Abort now" : "Abort" }}
        </button>
        <span v-if="whyNot" class="dim">{{ whyNot }}</span>
      </div>
      <div v-if="problem" class="problem" role="alert">{{ problem }}</div>
    </form>

    <UploadProgress v-if="layoutJob" :job="layoutJob" />

    <div v-if="reminder" class="reminder" role="status">
      <span>Layout uploaded. Don't forget to run <code>{{ reminder }}</code> in the terminal.</span>
      <button type="button" @click="reminder = null">Dismiss</button>
    </div>
  </section>
</template>

<style scoped>
.layout {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  padding: 14px 16px;
  gap: 10px;
  background: #0f1012;
  font-size: 13px;
  overflow-y: auto;
}
/* Same always-visible scroll bar as the terminal. */
.layout::-webkit-scrollbar {
  width: 12px;
}
.layout::-webkit-scrollbar-track {
  background: #16181c;
  border-left: 1px solid #23262b;
}
.layout::-webkit-scrollbar-thumb {
  background: #4a4f57;
  border-radius: 6px;
  border: 2px solid #16181c;
}
.layout::-webkit-scrollbar-thumb:hover {
  background: #6b727c;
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
  color: #8b949e;
}
.row .label {
  width: 60px;
  flex: none;
}
.text {
  width: 100%;
  box-sizing: border-box;
  resize: vertical;
  font-family: ui-monospace, "SF Mono", Menlo, Consolas, monospace;
  line-height: 1.4;
}
.version {
  width: 80px;
  font-family: ui-monospace, "SF Mono", Menlo, Consolas, monospace;
}
.help {
  color: #8b949e;
  font-size: 12px;
}
.help.bad,
.problem {
  color: #ff7b72;
}
.help.warn {
  color: #e3b341;
}
.dim {
  color: #8b949e;
}
.actions {
  margin-left: 70px;
}
.reminder {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 12px;
  border: 1px solid #3b2f12;
  border-radius: 6px;
  background: #1c170b;
  color: #e3b341;
}
.reminder span {
  flex: 1;
}
.reminder code {
  padding: 1px 6px;
  border-radius: 4px;
  background: #0f1012;
  color: #f0f0f0;
  font-family: ui-monospace, "SF Mono", Menlo, Consolas, monospace;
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
</style>
