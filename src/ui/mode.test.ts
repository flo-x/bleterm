import { describe, expect, it } from "vitest";
import { resolveMode } from "./mode";

describe("resolveMode", () => {
  it("desktop: Bluetooth inside Tauri, simulator in a plain browser", () => {
    expect(resolveMode({ target: "desktop", tauri: true })).toBe("ble");
    expect(resolveMode({ target: "desktop", tauri: false })).toBe("sim");
  });

  it("web: the server's Bluetooth", () => {
    expect(resolveMode({ target: "web", tauri: false })).toBe("ble");
  });

  it("honours sim and bench in every target, ignores other values", () => {
    for (const target of ["desktop", "web"] as const) {
      expect(resolveMode({ target, tauri: true, requested: "sim" })).toBe("sim");
      expect(resolveMode({ target, tauri: false, requested: "bench" })).toBe("bench");
    }
    expect(resolveMode({ target: "web", tauri: false, requested: "ble" })).toBe("ble");
    expect(resolveMode({ target: "desktop", tauri: false, requested: "nonsense" })).toBe("sim");
  });
});
