// Calls open in a separate browser window so screen sharing and navigating Slirc stay independent.
// The header headphones button asks first (confirm popover); /call and Join on a call card open
// directly.

export const CALL_WINDOW_FEATURES = "popup,noopener,noreferrer,width=960,height=680";

type Reactive = <T extends object>(value: T) => T;

export interface CallPanelDeps {
  title: () => string;
  openWindow: (url: string) => void;
  /** Posts the call link and opens it (slash-commands.ts startCall). */
  start: (topic: string) => Promise<void>;
  nextTick: (callback: () => void) => void;
  place: (popover: HTMLElement | undefined, anchor: HTMLElement | undefined) => void;
  /** Focuses the popover's confirm button once it renders. */
  focusConfirm: () => void;
}

export function createCallPanel(reactive: Reactive, deps: CallPanelDeps) {
  let anchor: HTMLElement | undefined;
  let pending: (() => void) | null = null;

  const panel = reactive({
    ask: "" as "" | "start",
    askName: "",

    // Opens a call link: Join on a call card, or the link of a call just started.
    open(url: string): void {
      // Join on a card stops its click, so the popover's click-outside never sees it.
      if (panel.ask) panel.cancel(false);
      deps.openWindow(url);
    },

    // The header's headphones button asks first; /call counts as intent and starts directly.
    askStart(button: HTMLElement): void {
      anchor = button;
      pending = () => { void deps.start(""); };
      panel.askName = deps.title();
      panel.ask = "start";
      deps.nextTick(deps.focusConfirm);
    },
    command(topic: string): void {
      if (panel.ask) panel.cancel(false);
      void deps.start(topic);
    },

    confirm(): void {
      const run = pending;
      panel.cancel(false);
      run?.();
    },
    cancel(restoreFocus = true): void {
      const back = anchor;
      panel.ask = "";
      pending = null;
      anchor = undefined;
      if (restoreFocus && back?.isConnected) back.focus();
    },
    placePopover(popover: HTMLElement): void {
      deps.place(popover, anchor);
    },
  });

  return panel;
}

export type CallPanel = ReturnType<typeof createCallPanel>;
