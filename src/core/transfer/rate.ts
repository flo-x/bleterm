/**
 * Transfer speed as an exponentially weighted average with a time constant, which also copes with
 * progress reports that come at irregular times. See D-053.
 *
 * Each report adds the bytes made since the previous one to a weighted sum of bytes, and the time since
 * the previous one to a weighted sum of seconds, after aging both by `exp(-dt / tau)`. The rate is the
 * ratio of the two sums. Compared with smoothing the instantaneous rate (`bytes / dt`), the ratio does
 * not start low, and it does not jump when two reports arrive a few milliseconds apart.
 *
 * With no report for a while, the rate falls on its own as if zero bytes had come in: `rateAt` takes the
 * time of the reading, so a stalled upload shows a falling speed.
 */

/** Time constant of the average, in seconds. */
export const RATE_TIME_CONSTANT_S = 3;

/** The state of the average: plain numbers, so that it can be part of an upload's job. */
export interface RateState {
  /** Weighted bytes. */
  bytes: number;
  /** Weighted seconds. */
  seconds: number;
  /** When the last report was taken into account, ms since the epoch. */
  at: number;
}

export function startRate(now: number): RateState {
  return { bytes: 0, seconds: 0, at: now };
}

/**
 * The state after `bytes` more bytes at time `now`. Reports at the same time as the previous one,
 * or earlier, change nothing (the bytes are then counted with the next report, if the caller keeps its
 * own total, as `FileUploader` does).
 */
export function addToRate(state: RateState, now: number, bytes: number, tau = RATE_TIME_CONSTANT_S): RateState {
  const dt = (now - state.at) / 1000;
  if (!(dt > 0)) return state;
  const aged = Math.exp(-dt / tau);
  const weight = tau * (1 - aged); // the time the new interval counts for
  return {
    bytes: state.bytes * aged + (bytes / dt) * weight,
    seconds: state.seconds * aged + weight,
    at: now,
  };
}

/** The speed in bytes per second at time `now`, or null before there is anything to say. */
export function rateAt(state: RateState | null, now: number, tau = RATE_TIME_CONSTANT_S): number | null {
  if (!state) return null;
  const dt = Math.max(0, (now - state.at) / 1000);
  const aged = Math.exp(-dt / tau);
  const seconds = state.seconds * aged + tau * (1 - aged);
  if (state.seconds <= 0 || seconds <= 0) return null;
  return (state.bytes * aged) / seconds;
}

/** Below this speed, no time remaining is shown: the estimate would be meaningless. */
export const MIN_RATE_FOR_ETA = 1;

/** Milliseconds left at `rate` bytes per second, or null when the rate is too low to say. */
export function remainingMs(bytesLeft: number, rate: number | null): number | null {
  if (rate === null || rate < MIN_RATE_FOR_ETA) return null;
  return Math.max(0, (bytesLeft / rate) * 1000);
}
