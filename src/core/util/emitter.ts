/** Minimal typed event emitter; `E` maps event names to payload types. */
export class Emitter<E extends object> {
  private handlers: { [K in keyof E]?: Array<(payload: E[K]) => void> } = {};

  on<K extends keyof E>(event: K, handler: (payload: E[K]) => void): () => void {
    (this.handlers[event] ??= []).push(handler);
    return () => {
      this.handlers[event] = this.handlers[event]?.filter((h) => h !== handler);
    };
  }

  emit<K extends keyof E>(event: K, payload: E[K]): void {
    this.handlers[event]?.slice().forEach((h) => h(payload));
  }
}
