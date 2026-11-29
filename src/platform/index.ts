import { LastDeviceStore, LAST_DEVICE_KEY } from "../core/persist/lastDevice";
import type { KeyValueStorage } from "../core/persist/storage";
import type { FileSource } from "../core/transfer/fileSource";
import { SimulatedTransport } from "../core/transport/simulated";
import type { Transport } from "../core/transport/types";
import { WebSocketTransport, resolveServerUrl } from "../core/transport/webSocket";
import { resolveMode, type AppMode, type BuildTarget } from "../ui/mode";
import { createIndexedDbHandleStore } from "./handleStore";
import { WebHost, type Host } from "./host";
import { takeoverQuestion } from "./takeover";
import { chooseWithFileInput, createWebFileSource } from "./webFiles";

export interface Platform {
  target: BuildTarget;
  mode: AppMode;
  transport: Transport;
  host: Host;
  /** Chooses files for upload and reads them again later; differs per build and browser. */
  files: FileSource;
  /** Browser storage, when the browser allows it. */
  storage?: KeyValueStorage;
  /** Remembers the last device in `storage`; none for the test bench. */
  lastDevice?: LastDeviceStore;
}

/** Chrome and Edge keep file handles (File System Access API); other browsers fall back to a plain input. */
function createBrowserFileSource(): FileSource {
  type Picker = NonNullable<Parameters<typeof createWebFileSource>[0]['showOpenFilePicker']>;
  const current = () => (window as unknown as { showOpenFilePicker?: Picker }).showOpenFilePicker;
  return createWebFileSource({
    // Looked up at each use, not once, so that the browser's own function is always the one called.
    showOpenFilePicker: typeof current() === "function" ? (options) => current()!.call(window, options) : undefined,
    store: createIndexedDbHandleStore(),
    chooseWithInput: chooseWithFileInput,
  });
}

function browserStorage(): KeyValueStorage | undefined {
  try {
    return window.localStorage;
  } catch {
    return undefined; // storage blocked by the browser
  }
}

/**
 * Browser storage is used by both targets: in the web build it keeps the choice in the browser
 * that made it, in the desktop app it is the webview's own storage on this machine. The simulator
 * has its own key, so a simulated device is never offered to a real session or the reverse.
 */
function createLastDeviceStore(mode: AppMode, storage: KeyValueStorage | undefined): LastDeviceStore | undefined {
  if (mode === "bench" || !storage) return undefined;
  return new LastDeviceStore(storage, mode === "sim" ? `${LAST_DEVICE_KEY}.sim` : LAST_DEVICE_KEY);
}

/**
 * Builds the transport and host for this build target, which is fixed when the bundle is
 * built (`VITE_BLETERM_TARGET`). The desktop-only modules are imported dynamically, behind
 * that build-time constant, so the web bundle does not contain Tauri code.
 */
export async function createPlatform(): Promise<Platform> {
  const requested = new URLSearchParams(location.search).get("mode") ?? import.meta.env.VITE_BLETERM_MODE;

  if (import.meta.env.VITE_BLETERM_TARGET === "web") {
    const mode = resolveMode({ target: "web", tauri: false, requested });
    const host = new WebHost();
    const transport =
      mode === "sim"
        ? new SimulatedTransport()
        : new WebSocketTransport(resolveServerUrl(location, import.meta.env.VITE_BLETERM_SERVER), {
            confirmTakeover: (info, signal) => host.ui.confirm(takeoverQuestion(info), signal),
            onReplaced: (by) =>
              host.ui.notice(`Another client (${by}) took over the device. Reload the page to use it again.`),
          });
    const storage = browserStorage();
    return {
      target: "web",
      mode,
      transport,
      host,
      files: createBrowserFileSource(),
      storage,
      lastDevice: createLastDeviceStore(mode, storage),
    };
  }

  const desktop = await import("./desktop");
  const tauri = await desktop.isTauriWindow();
  const mode = resolveMode({ target: "desktop", tauri, requested });
  const transport = mode === "sim" ? new SimulatedTransport() : await desktop.createTransport();
  const storage = browserStorage();
  return {
    target: "desktop",
    mode,
    transport,
    host: tauri ? desktop.createHost() : new WebHost(),
    files: tauri ? desktop.createFileSource() : createBrowserFileSource(),
    storage,
    lastDevice: createLastDeviceStore(mode, storage),
  };
}
