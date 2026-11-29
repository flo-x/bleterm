<script setup lang="ts">
import { nextTick, onBeforeUnmount, ref, watch } from "vue";
import { menuPosition, nextMenuIndex } from "./menuNav";

export interface MenuItem {
  id: string;
  label: string;
  disabled?: boolean;
}

const props = defineProps<{
  /** The text on the button. */
  label: string;
  /** The accessible name of the button and of the menu, which should say what the menu is for. */
  accessibleName: string;
  items: MenuItem[];
  disabled?: boolean;
}>();
const emit = defineEmits<{ select: [id: string] }>();

let counter = 0;
const menuId = `action-menu-${Math.random().toString(36).slice(2)}-${counter++}`;

const open = ref(false);
const button = ref<HTMLButtonElement | null>(null);
const menu = ref<HTMLElement | null>(null);
const itemEls = ref<HTMLElement[]>([]);
const position = ref({ top: 0, left: 0 });

function focusItem(index: number | null) {
  if (index !== null) itemEls.value[index]?.focus();
}

/** Opens the menu below (or above) the button and focuses an item: the first, or the last for ArrowUp. */
async function show(key = "ArrowDown") {
  if (props.disabled || open.value) return;
  open.value = true;
  await nextTick();
  const b = button.value?.getBoundingClientRect();
  const m = menu.value?.getBoundingClientRect();
  if (b && m) {
    position.value = menuPosition(b, m, { width: window.innerWidth, height: window.innerHeight });
  }
  focusItem(nextMenuIndex(key === "ArrowUp" ? 0 : -1, props.items, key === "ArrowUp" ? "ArrowUp" : "ArrowDown"));
}

function close(returnFocus: boolean) {
  if (!open.value) return;
  open.value = false;
  if (returnFocus) void nextTick(() => button.value?.focus());
}

function choose(item: MenuItem) {
  if (item.disabled) return;
  close(true);
  emit("select", item.id);
}

function onButtonKeydown(e: KeyboardEvent) {
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault();
    void show(e.key);
  }
}

function onMenuKeydown(e: KeyboardEvent) {
  if (e.key === "Escape") {
    e.preventDefault();
    close(true);
  } else if (e.key === "Tab") {
    close(false); // the focus moves on by itself
  } else {
    const current = itemEls.value.findIndex((el) => el === document.activeElement);
    const next = nextMenuIndex(current, props.items, e.key);
    if (next !== null) {
      e.preventDefault();
      focusItem(next);
    }
  }
}

function onOutsidePointer(e: Event) {
  const target = e.target as Node;
  if (!menu.value?.contains(target) && !button.value?.contains(target)) close(false);
}

const closeOnMove = () => close(false);

watch(open, (isOpen) => {
  const method = isOpen ? "addEventListener" : "removeEventListener";
  document[method]("pointerdown", onOutsidePointer, true);
  window[method]("resize", closeOnMove);
  window[method]("scroll", closeOnMove, true); // the menu is fixed, so it would stay behind a scrolled list
});
watch(
  () => props.disabled,
  (disabled) => {
    if (disabled) close(false);
  },
);

onBeforeUnmount(() => {
  document.removeEventListener("pointerdown", onOutsidePointer, true);
  window.removeEventListener("resize", closeOnMove);
  window.removeEventListener("scroll", closeOnMove, true);
});
</script>

<template>
  <span class="action-menu">
    <button
      ref="button"
      type="button"
      class="trigger"
      aria-haspopup="menu"
      :aria-expanded="open"
      :aria-controls="open ? menuId : undefined"
      :aria-label="accessibleName"
      :disabled="disabled"
      @click="open ? close(false) : show()"
      @keydown="onButtonKeydown"
    >
      {{ label }} <span aria-hidden="true" class="caret">▾</span>
    </button>
    <div
      v-if="open"
      :id="menuId"
      ref="menu"
      class="menu"
      role="menu"
      :aria-label="accessibleName"
      :style="{ top: `${position.top}px`, left: `${position.left}px` }"
      @keydown="onMenuKeydown"
    >
      <button
        v-for="item in items"
        :key="item.id"
        ref="itemEls"
        type="button"
        role="menuitem"
        class="item"
        :disabled="item.disabled"
        @click="choose(item)"
      >
        {{ item.label }}
      </button>
    </div>
  </span>
</template>

<style scoped>
.action-menu {
  display: inline-block;
}
.trigger {
  font-size: 12px;
  padding: 2px 8px;
  white-space: nowrap;
}
.caret {
  font-size: 10px;
}
.menu {
  position: fixed;
  z-index: 10;
  display: flex;
  flex-direction: column;
  min-width: 120px;
  padding: 4px;
  background: #1b1e23;
  border: 1px solid #3a3f47;
  border-radius: 6px;
  box-shadow: 0 6px 18px rgba(0, 0, 0, 0.5);
}
.item {
  text-align: left;
  border: none;
  border-radius: 4px;
  background: transparent;
  padding: 5px 10px;
  white-space: nowrap;
}
.item:hover,
.item:focus-visible {
  background: #1f6feb;
  color: #fff;
  outline: none;
}
.item:disabled {
  opacity: 0.45;
}
</style>
