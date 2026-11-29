import type { SelectorUpdate } from "../protocol/codec";

export class CommandListTimeout extends Error {
  constructor(readonly service: string, timeoutMs: number) {
    super(`No command list for "${service}" within ${timeoutMs} ms`);
  }
}

interface Waiter {
  service: string;
  resolve: (items: string[]) => void;
}

/**
 * Tracks the service list, the service currently selected on the device and the command list
 * of each service. Command lists stay valid until `clear()`, i.e. until the next connection.
 */
export class CommandVocabulary {
  services: string[] = [];
  /** Index of the service selected on the device, as far as the app knows. */
  selectedIndex: number | null = null;
  readonly lists = new Map<string, string[]>();
  /** A command list that arrived while the selected service was unknown (CMDCMD before CMDSVC). */
  private unassigned: string[] | null = null;
  private waiters: Waiter[] = [];

  get selectedService(): string | undefined {
    return this.selectedIndex === null ? undefined : this.services[this.selectedIndex];
  }

  /** Returns true when the service list changed, which discards every cached command list. */
  applyServiceSelector(update: SelectorUpdate): boolean {
    let changed = false;
    if (update.items && !sameItems(update.items, this.services)) {
      this.services = update.items;
      this.lists.clear();
      changed = true;
    }
    if (update.index !== null) this.selectedIndex = update.index;
    if (this.unassigned && this.selectedService) {
      const items = this.unassigned;
      this.unassigned = null;
      this.storeCommands(items);
    }
    return changed;
  }

  applyCommandSelector(update: SelectorUpdate): void {
    if (update.items) this.storeCommands(update.items);
  }

  /** Records that the app is about to ask the device to select `service`. */
  markSelected(service: string): void {
    const index = this.services.indexOf(service);
    if (index < 0) throw new Error(`Unknown service "${service}"`);
    this.selectedIndex = index;
  }

  /** Resolves with the command list of `service`, immediately if cached. */
  waitForCommands(service: string, timeoutMs: number): Promise<string[]> {
    const cached = this.lists.get(service);
    if (cached) return Promise.resolve(cached);
    return new Promise((resolve, reject) => {
      const waiter: Waiter = {
        service,
        resolve: (items) => {
          clearTimeout(timer);
          resolve(items);
        },
      };
      const timer = setTimeout(() => {
        this.waiters = this.waiters.filter((w) => w !== waiter);
        reject(new CommandListTimeout(service, timeoutMs));
      }, timeoutMs);
      this.waiters.push(waiter);
    });
  }

  clear(): void {
    this.services = [];
    this.selectedIndex = null;
    this.lists.clear();
    this.unassigned = null;
  }

  private storeCommands(items: string[]): void {
    const service = this.selectedService;
    if (!service) {
      this.unassigned = items;
      return;
    }
    this.lists.set(service, items);
    const ready = this.waiters.filter((w) => w.service === service);
    this.waiters = this.waiters.filter((w) => w.service !== service);
    ready.forEach((w) => w.resolve(items));
  }
}

export interface LearnResult {
  learned: string[];
  failed: string[];
}

/**
 * Selects every service once so the device sends each command list, then returns to the
 * service that was selected before.
 *
 * The device only sends a command list when the selection changes, so services are visited
 * starting after the current one and ending on it; cached services are skipped. A service that
 * does not answer in time is reported in `failed` and learning continues.
 */
export async function learnAllCommandLists(
  vocab: CommandVocabulary,
  select: (service: string) => Promise<void>,
  timeoutMs: number,
  onService?: (service: string, result: string[] | Error) => void,
): Promise<LearnResult> {
  const result: LearnResult = { learned: [], failed: [] };
  const services = [...vocab.services];
  const start = vocab.selectedIndex ?? -1;
  const order = services.map((_, i) => services[(start + 1 + i) % services.length]);

  for (const [i, service] of order.entries()) {
    const isOriginal = i === order.length - 1 && start >= 0;
    const cached = vocab.lists.has(service);
    if (cached && !(isOriginal && vocab.selectedService !== service)) continue;

    const waiting = vocab.waitForCommands(service, timeoutMs);
    waiting.catch(() => undefined);
    vocab.markSelected(service);
    await select(service);
    if (cached) continue;
    try {
      const items = await waiting;
      result.learned.push(service);
      onService?.(service, items);
    } catch (e) {
      result.failed.push(service);
      onService?.(service, e as Error);
    }
  }
  return result;
}

function sameItems(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}
