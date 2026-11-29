/**
 * Timing of a file upload. These are the values to change when tuning; they are documented,
 * with the reasoning, in docs/FILETRANSFER.md. Messages can be lost in both directions, so
 * silence is answered actively (see `FileUploader`).
 */
export interface UploadOptions {
  /**
   * After sending the start message (`CMDSFS`), how long to wait for the device's first block
   * request before sending the start again. Also used after a reconnection.
   */
  startTimeoutMs: number;
  /** How many times the start message is re-sent before the upload fails. */
  startRetries: number;
  /**
   * How long the transfer may be quiet (no block request, no progress in a status) before the
   * app asks the device for its status and, on the next expiry, re-sends the last block. Each
   * block request restarts this timer. Also the time to wait for the device to confirm an abort.
   */
  quietTimeoutMs: number;
  /**
   * How many quiet expiries are answered with a query (and, from the second on, a block
   * re-send) before the next one fails the transfer. Total silence therefore fails the upload
   * after `(maxQuietRetries + 1) * quietTimeoutMs`.
   */
  maxQuietRetries: number;
  /**
   * How many block requests in a row may ask for a block that was already sent (any offset at or
   * before the furthest one asked for so far) before the upload is aborted. Every such request is
   * answered with the block; the next one after this many aborts. A request for a new block starts
   * the count again.
   */
  maxRepeatedRequests: number;
  /**
   * While sending, how long the device may go without any block request, for a new block or an old
   * one, before the upload is aborted. The quiet ladder (queries and re-sends) runs inside this time;
   * a status does not extend it.
   */
  noRequestTimeoutMs: number;
  /**
   * After the user cancelled, or after an upload ended in an abort, block requests that still
   * arrive are answered with a new abort message, but at most one per this time.
   */
  abortResendGapMs: number;
}

export const DEFAULT_UPLOAD_OPTIONS: UploadOptions = {
  startTimeoutMs: 5_000,
  startRetries: 3,
  quietTimeoutMs: 10_000,
  maxQuietRetries: 3,
  maxRepeatedRequests: 10,
  noRequestTimeoutMs: 30_000,
  abortResendGapMs: 1_000,
};
