export interface MenuNavItem {
  disabled?: boolean;
}

/**
 * The item to focus after `key` in a menu, or null when the key does not move the focus. Disabled
 * items are skipped; the arrows wrap around; `current` is the focused index, or -1 for none.
 */
export function nextMenuIndex(current: number, items: readonly MenuNavItem[], key: string): number | null {
  const enabled = items.map((item, index) => (item.disabled ? -1 : index)).filter((index) => index >= 0);
  if (enabled.length === 0) return null;
  switch (key) {
    case "Home":
      return enabled[0];
    case "End":
      return enabled[enabled.length - 1];
    case "ArrowDown":
      return enabled.find((index) => index > current) ?? enabled[0];
    case "ArrowUp":
      return [...enabled].reverse().find((index) => index < current) ?? enabled[enabled.length - 1];
    default:
      return null;
  }
}

/** Where a menu of `menu` size goes, below its button or above it when there is no room, kept on screen. */
export function menuPosition(
  button: { top: number; bottom: number; right: number },
  menu: { width: number; height: number },
  viewport: { width: number; height: number },
  margin = 8,
): { top: number; left: number } {
  const left = Math.max(margin, Math.min(button.right - menu.width, viewport.width - menu.width - margin));
  const below = button.bottom + 4;
  const top = below + menu.height > viewport.height - margin ? Math.max(margin, button.top - menu.height - 4) : below;
  return { top, left };
}
