/** Asks the user a yes/no question. Resolves false when answered with anything but yes; `signal` aborts a question that became moot. */
export type Confirm = (question: string, signal: AbortSignal) => Promise<boolean>;

/** What the platform needs from the UI, supplied by the terminal view once it exists. */
export interface UiHooks {
  confirm: Confirm;
  /** Shows a message the user must not miss, even though no command is running. */
  notice(text: string): void;
}

/** What the UI needs from the environment it runs in, apart from the transport. */
export interface Host {
  /** Whether `/quit` can close the application; a browser tab cannot be closed by the page. */
  readonly canQuit: boolean;
  quit(): Promise<void>;
  /** The UI registers itself here; platform code (e.g. the transport) reaches the user through it. */
  attachUi(ui: UiHooks): void;
}

/** Host for a browser page. Until a UI is attached, questions are answered "no". */
export class WebHost implements Host {
  readonly canQuit = false;
  ui: UiHooks = { confirm: () => Promise.resolve(false), notice: () => undefined };

  quit(): Promise<void> {
    return Promise.resolve();
  }

  attachUi(ui: UiHooks): void {
    this.ui = ui;
  }
}
