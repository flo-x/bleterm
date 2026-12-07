<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from "vue";
import type { Session } from "../core/session/session";
import { formatClock } from "../core/util/clock";

const props = defineProps<{ session: Session }>();

/** Bumped on every new message so the lists, which read the session's store, are drawn again. */
const revision = ref(0);
const selected = ref<string | null>(null);
let off: (() => void) | null = null;

const summaries = computed(() => (revision.value, props.session.unhandled.summaries()));
const messages = computed(() => (revision.value, selected.value === null ? [] : props.session.unhandled.messages(selected.value)));

onMounted(() => {
  off = props.session.events.on("unhandled", () => revision.value++);
});
onUnmounted(() => off?.());

function clear() {
  props.session.unhandled.clear();
  selected.value = null;
  revision.value++;
}
</script>

<template>
  <div class="messages">
    <header>
      <template v-if="selected === null">
        <span class="title">Messages not handled by the app</span>
        <span class="hint">up to {{ session.unhandled.maxPerControl }} per control</span>
      </template>
      <template v-else>
        <button type="button" @click="selected = null">← All controls</button>
        <span class="title">{{ selected }}</span>
        <span class="hint">newest first</span>
      </template>
      <button type="button" class="clear" :disabled="summaries.length === 0" @click="clear">Clear</button>
    </header>

    <div class="body">
      <p v-if="selected === null && summaries.length === 0" class="empty">No such message received yet.</p>

      <table v-else-if="selected === null">
        <thead>
          <tr>
            <th scope="col">Control ID</th>
            <th scope="col">Last message</th>
            <th scope="col">Received</th>
            <th scope="col" class="num">Kept</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="s in summaries" :key="s.controlId">
            <th scope="row">
              <button type="button" class="link" @click="selected = s.controlId">{{ s.controlId }}</button>
            </th>
            <td class="value">{{ s.last.value }}</td>
            <td class="time">{{ formatClock(s.last.at) }}</td>
            <td class="num">{{ s.count }}</td>
          </tr>
        </tbody>
      </table>

      <p v-else-if="messages.length === 0" class="empty">No messages kept for this control.</p>
      <table v-else>
        <thead>
          <tr>
            <th scope="col">Received</th>
            <th scope="col">Type</th>
            <th scope="col">Message</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="(m, i) in messages" :key="`${m.at}-${i}`">
            <td class="time">{{ formatClock(m.at) }}</td>
            <td class="type">{{ m.type }}</td>
            <td class="value">{{ m.value }}</td>
          </tr>
        </tbody>
      </table>
    </div>
  </div>
</template>

<style scoped>
.messages {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  background: #0f1012;
  color: #e6e6e6;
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
.clear {
  margin-left: auto;
}
header button {
  border: 1px solid #23262b;
  border-radius: 4px;
  background: transparent;
  color: #c9d1d9;
  padding: 2px 8px;
}
header button:disabled {
  opacity: 0.5;
}
.body {
  flex: 1;
  overflow-y: auto;
  padding: 8px 12px;
}
.empty {
  color: #8b949e;
}
table {
  width: 100%;
  border-collapse: collapse;
}
th,
td {
  padding: 3px 12px 3px 0;
  text-align: left;
  vertical-align: top;
  font-weight: normal;
}
thead th {
  color: #8b949e;
  border-bottom: 1px solid #23262b;
}
.num {
  text-align: right;
}
.time,
.type {
  white-space: nowrap;
  color: #8b949e;
}
.value {
  white-space: pre-wrap;
  word-break: break-word;
}
.link {
  border: none;
  background: transparent;
  color: #6cb6ff;
  padding: 0;
  font: inherit;
  cursor: pointer;
}
.link:hover {
  text-decoration: underline;
}
button:focus-visible {
  outline: 2px solid #6cb6ff;
  outline-offset: 2px;
}
</style>
