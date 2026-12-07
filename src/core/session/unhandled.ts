/** A received message that no part of the app interprets, kept to be looked at in the Messages tab. */
export interface UnhandledMessage {
  /** When the whole line had been received, in milliseconds since the epoch. */
  at: number;
  /** The DashIO message type (`TEXT`, `SLCTR`, `BTTN`, ...). */
  type: string;
  /** The data after the control ID, fields joined by a tab; empty when there are none. */
  value: string;
}

export interface ControlSummary {
  controlId: string;
  count: number;
  last: UnhandledMessage;
}

export const DEFAULT_MAX_UNHANDLED_PER_CONTROL = 100;

/**
 * The unhandled messages in memory, per control ID. Each control keeps at most `maxPerControl` messages:
 * when a new one comes in beyond that, the oldest of that control is dropped.
 */
export class UnhandledStore {
  private readonly byControl = new Map<string, UnhandledMessage[]>();

  constructor(readonly maxPerControl = DEFAULT_MAX_UNHANDLED_PER_CONTROL) {}

  add(controlId: string, message: UnhandledMessage): void {
    let list = this.byControl.get(controlId);
    if (!list) this.byControl.set(controlId, (list = []));
    list.push(message);
    if (list.length > this.maxPerControl) list.splice(0, list.length - this.maxPerControl);
  }

  /** Every control that has messages, sorted by control ID, with its latest message. */
  summaries(): ControlSummary[] {
    return [...this.byControl.entries()]
      .map(([controlId, list]) => ({ controlId, count: list.length, last: list[list.length - 1] }))
      .sort((a, b) => (a.controlId < b.controlId ? -1 : a.controlId > b.controlId ? 1 : 0));
  }

  /** The kept messages of one control, the most recently received first. */
  messages(controlId: string): UnhandledMessage[] {
    return [...(this.byControl.get(controlId) ?? [])].reverse();
  }

  clear(): void {
    this.byControl.clear();
  }
}
