import { computed, onMounted, onUnmounted, ref } from "vue";
import type { Session, SessionState } from "../core/session/session";
import { compressionSupport } from "../core/transfer/compressionSupport";
import { ACTIVE_UPLOAD_STATES, type FileUploader, type UploadJob } from "../core/transfer/uploader";

/**
 * The part of the upload state every tab that can start an upload needs: the current job, the state
 * of the link, and whether an upload is running. There is one uploader for the whole app, so what
 * one tab starts is seen by the others.
 */
export function useUploadState(uploader: FileUploader, session: Session) {
  const job = ref<UploadJob | null>(uploader.job);
  const linkState = ref<SessionState>(session.state);
  /** What the connected firmware accepts (its `fileCompression` capability); changes when the capabilities arrive. */
  const support = ref(compressionSupport(session.firmwareCapabilities));
  const running = computed(() => job.value !== null && ACTIVE_UPLOAD_STATES.includes(job.value.state));

  const offs: Array<() => void> = [];
  onMounted(() => {
    offs.push(
      uploader.events.on("job", (j) => (job.value = j)),
      session.events.on("state", (s) => (linkState.value = s)),
      session.events.on("capabilities", (c) => (support.value = compressionSupport(c))),
    );
  });
  onUnmounted(() => offs.forEach((off) => off()));

  return { job, linkState, running, support };
}
