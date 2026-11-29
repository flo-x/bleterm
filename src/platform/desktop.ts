/** Desktop (Tauri) specifics. Only the desktop build imports this module. */
import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { open } from "@tauri-apps/plugin-dialog";
import { exists, readFile, stat } from "@tauri-apps/plugin-fs";
import type { FileSource } from "../core/transfer/fileSource";
import { createDesktopFileSource } from "./desktopFiles";
import { TauriBleTransport } from "../core/transport/tauriBle";
import type { Transport } from "../core/transport/types";
import type { Host } from "./host";

export function isTauriWindow(): boolean {
  return isTauri();
}

export function createTransport(): Transport {
  return new TauriBleTransport();
}

export function createHost(): Host {
  return {
    canQuit: true,
    quit: () => getCurrentWindow().close(),
    attachUi: () => undefined, // nothing on the desktop needs to ask the user outside a command
  };
}

/**
 * Files are chosen with the system dialog and read with the fs plugin by path. The dialog adds
 * the chosen file to the fs scope, and the persisted-scope plugin keeps it there after a restart.
 */
export function createFileSource(): FileSource {
  return createDesktopFileSource({
    open: async (options) => {
      const picked = await open(options);
      return typeof picked === "string" ? picked : null;
    },
    stat: async (path) => ({ size: (await stat(path)).size }),
    readFile,
    exists,
  });
}
