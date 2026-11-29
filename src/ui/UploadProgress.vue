<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from "vue";
import type { UploadJob } from "../core/transfer/uploader";
import { rateAt, remainingMs } from "../core/transfer/rate";
import { formatBytes, formatDuration, formatRate, percent } from "./format";

/** The progress of one upload: state, names, elapsed time, bar and bytes. Shared by the tabs that start uploads. */
const props = defineProps<{ job: UploadJob }>();

const now = ref(Date.now());
let ticker: ReturnType<typeof setInterval> | undefined;
onMounted(() => (ticker = setInterval(() => (now.value = Date.now()), 1000)));
onUnmounted(() => clearInterval(ticker));

const progress = computed(() => percent(props.job.offset, props.job.size));
/** The speed while data is flowing; it falls by itself when nothing arrives. Not shown while paused or once ended. */
const rate = computed(() =>
  props.job.state === "sending" && !props.job.paused ? rateAt(props.job.rate, now.value) : null,
);
const remaining = computed(() => remainingMs(props.job.size - props.job.offset, rate.value));
const elapsed = computed(() => formatDuration((props.job.finishedAt ?? now.value) - props.job.startedAt));
const stateText = computed(() => {
  switch (props.job.state) {
    case "starting":
      return "Starting…";
    case "sending":
      return props.job.paused ? "Waiting for the reconnection…" : "Sending";
    case "cancelling":
      return "Aborting…";
    case "ok":
      return "Done";
    case "error":
      return "Failed";
    case "cancelled":
      return "Aborted";
  }
  return "";
});
</script>

<template>
  <div class="progress" aria-live="polite">
    <div class="progress-head">
      <span class="state" :class="job.state">{{ stateText }}</span>
      <span class="dim">{{ job.fileName }} → {{ job.target }}</span>
      <span class="dim right">{{ elapsed }}</span>
    </div>
    <progress :value="progress" max="100" :aria-label="`Upload progress, ${progress} percent`" />
    <div class="dim metrics">
      <span class="m pct">{{ progress }}%</span>
      <span class="m bytes">{{ formatBytes(job.offset) }} of {{ formatBytes(job.size) }}</span>
      <span class="m rate">{{ rate !== null ? formatRate(rate) : "—" }}</span>
      <span class="m eta">{{ remaining !== null ? `about ${formatDuration(remaining)} left` : "—" }}</span>
      <span class="m resent">re-sent {{ formatBytes(job.resentBytes) }}</span>
      <span v-if="job.compression.kind === 'tamp'" class="m comp" data-testid="compression">
        compressed from {{ formatBytes(job.originalSize) }} to {{ formatBytes(job.size) }}
      </span>
      <span v-else-if="job.compressionNote" class="m comp">{{ job.compressionNote }}</span>
      <span v-if="job.message" class="message">{{ job.message }}</span>
    </div>
  </div>
</template>

<style scoped>
.progress {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 10px 12px;
  border: 1px solid #23262b;
  border-radius: 6px;
}
.progress-head {
  display: flex;
  gap: 10px;
  align-items: baseline;
}
.dim {
  color: #8b949e;
}
/* Proportional font kept, but digits of equal width, and each figure in a slot at least as wide as its
   longest usual text: the slots stay put while the numbers change. */
.progress {
  font-variant-numeric: tabular-nums;
}
.metrics {
  display: flex;
  flex-wrap: wrap;
  gap: 2px 18px;
}
.m {
  white-space: nowrap;
}
.pct {
  min-width: 4ch;
}
.bytes {
  min-width: 21ch;
}
.rate {
  min-width: 11ch;
}
.eta {
  min-width: 17ch;
}
.resent {
  min-width: 16ch;
}
.right {
  margin-left: auto;
}
progress {
  width: 100%;
  height: 10px;
}
.state.sending,
.state.starting,
.state.cancelling {
  color: #e3b341;
}
.state.ok {
  color: #7ee787;
}
.state.error {
  color: #ff7b72;
}
.state.cancelled {
  color: #8b949e;
}
</style>
