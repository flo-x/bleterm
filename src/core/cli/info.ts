import type { Session } from "../session/session";

/** Lines printed by `/info`: link, DashIO device and traffic details of the current connection. */
export function connectionInfo(s: Session, now = Date.now()): string[] {
  const { link, who, stats, state, vocab } = s;
  if (state === "idle") return ["Not connected. Type /scan, then /connect <n>"];

  const rows: Array<string | [string, string]> = ["Connection"];
  const uptime = state === "ready" && stats.readySince !== null ? `, up ${formatDuration(now - stats.readySince)}` : "";
  rows.push(["State", `${state}${uptime}, ${count(stats.reconnects, "reconnection")}`]);

  if (link) {
    rows.push(["Device", link.name || "(no name)"]);
    rows.push(["BLE identifier", link.id]);
    const rssi = s.devices.find((d) => d.id === link.id)?.rssi;
    if (rssi != null) rows.push(["RSSI", `${rssi} dBm (when scanned)`]);
    rows.push("BLE link");
    rows.push(["MTU", `${link.mtu} bytes (max write ${link.maxWrite} bytes)`]);
    rows.push([
      "Writes",
      `${link.writeWithResponse ? "with" : "without"} response, ${s.options.chunkDelayMs} ms between chunks`,
    ]);
    if (link.notifyUuid === link.writeUuid) {
      rows.push(["Characteristic", link.notifyUuid]);
    } else {
      rows.push(["Notify char.", link.notifyUuid]);
      rows.push(["Write char.", link.writeUuid]);
    }
    rows.push(["Properties", link.properties]);
  }

  if (who) {
    rows.push("DashIO");
    rows.push(["Device ID", who.deviceId]);
    rows.push(["Device type", who.deviceType]);
    rows.push(["Device name", who.deviceName]);
    rows.push(["Config revision", String(who.configRev)]);
    const caps = s.firmwareCapabilities;
    rows.push(["Firmware caps", caps ? JSON.stringify(caps.raw) : "none received (no FW_CAP)"]);
    rows.push(["Command format", s.usesCommandLine ? "one message, TEXT CMDLN" : "CMDSVC, CMDCMD, CMDARG, CMDRUN"]);
    const learned = vocab.services.filter((svc) => vocab.lists.has(svc)).length;
    rows.push(["Services", `${vocab.services.length} (${learned} command lists learned)`]);
  }

  rows.push("Traffic");
  rows.push(["Sent", `${count(stats.txMessages, "message")}, ${count(stats.txBytes, "byte")}`]);
  rows.push([
    "Received",
    `${count(stats.rxMessages, "message")}, ${count(stats.rxBytes, "byte")} in ` +
      `${count(stats.rxChunks, "notification")} (largest ${stats.largestRxChunk} bytes)`,
  ]);

  return rows.map((r) => (typeof r === "string" ? r : `  ${r[0].padEnd(18)}${r[1]}`));
}

export function formatDuration(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const sec = total % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  if (h) return `${h}h${pad(m)}m${pad(sec)}s`;
  if (m) return `${m}m${pad(sec)}s`;
  return `${sec}s`;
}

function count(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? "" : "s"}`;
}
