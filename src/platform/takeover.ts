import type { BusyInfo } from "../core/transport/wire";

/** The question shown when the server's Bluetooth is in use by another client. */
export function takeoverQuestion(info: BusyInfo, locale?: string): string {
  const since = new Date(info.since);
  const time = Number.isNaN(since.getTime()) ? "" : ` since ${since.toLocaleTimeString(locale)}`;
  return `The device is in use by another client (${info.peer})${time}. Take it over? The other client is disconnected.`;
}
