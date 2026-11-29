/** `ble`: real device (Bluetooth here, or on the server in the web build); `sim`: simulated device; `bench`: the BLE test bench. */
export type AppMode = "ble" | "sim" | "bench";

/** `desktop`: the Tauri app; `web`: the browser build served by `bleterm-server`. Fixed at build time. */
export type BuildTarget = "desktop" | "web";

export interface ModeInputs {
  target: BuildTarget;
  /** Running inside a Tauri window (only meaningful for the desktop target). */
  tauri: boolean;
  /** The `?mode=` query value, or `VITE_BLETERM_MODE`. */
  requested?: string | null;
}

/**
 * `?mode=` / `VITE_BLETERM_MODE` can ask for `sim` or `bench`. Otherwise the web build talks
 * to the server's Bluetooth; the desktop build uses Bluetooth inside Tauri and the simulator
 * in a plain browser (`npm run dev`), where Bluetooth is unavailable.
 */
export function resolveMode({ target, tauri, requested }: ModeInputs): AppMode {
  if (requested === "sim" || requested === "bench") return requested;
  if (target === "web") return "ble";
  return tauri ? "ble" : "sim";
}
