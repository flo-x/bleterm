export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export const noop = () => undefined;

/** Runs async operations one at a time, in submission order, whether earlier ones succeed or fail. */
export class OperationQueue {
  private tail: Promise<unknown> = Promise.resolve();
  private count = 0;

  /** Operations submitted and not finished yet, the running one included. */
  get pending(): number {
    return this.count;
  }

  run<T>(operation: () => Promise<T>): Promise<T> {
    this.count++;
    const result = this.tail.then(operation);
    this.tail = result.then(noop, noop).then(() => void this.count--);
    return result;
  }
}
