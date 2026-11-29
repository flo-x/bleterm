<script setup lang="ts">
import type { Platform } from "./platform";
import BleTestBench from "./spike/BleTestBench.vue";
import MainView from "./ui/MainView.vue";

defineProps<{ platform: Platform }>();
</script>

<template>
  <BleTestBench v-if="platform.mode === 'bench'" :transport="platform.transport" />
  <MainView v-else :platform="platform" />
</template>

<style>
html,
body {
  margin: 0;
  background: #0f1012;
  color: #e6e6e6;
  font-family: -apple-system, "Segoe UI", system-ui, sans-serif;
  font-size: 14px;
}
input,
select,
textarea,
button {
  font: inherit;
  font-size: 13px;
  color: inherit;
  background: #26292f;
  border: 1px solid #3a3f47;
  border-radius: 4px;
  padding: 4px 6px;
}
button {
  cursor: pointer;
}
button:disabled {
  opacity: 0.45;
  cursor: default;
}
</style>
