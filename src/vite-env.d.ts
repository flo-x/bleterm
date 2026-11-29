/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** `web` for the browser build served by bleterm-server; anything else is the desktop build. */
  readonly VITE_BLETERM_TARGET?: string;
  /** `sim` or `bench` to force a mode. */
  readonly VITE_BLETERM_MODE?: string;
  /** Web build: full `ws(s)://` URL of the server, instead of `/ws` on the page's origin. */
  readonly VITE_BLETERM_SERVER?: string;
}

declare module "*.vue" {
  import type { DefineComponent } from "vue";
  const component: DefineComponent<{}, {}, any>;
  export default component;
}
