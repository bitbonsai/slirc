// Calls open in a separate browser window so screen sharing and navigating Slirc stay independent.
// The header headphones button asks first (confirm popover); /call and Join on a call card open
// directly.

export const CALL_WINDOW_FEATURES = "popup,noopener,noreferrer,width=960,height=680";

interface MacCallHost {
  webkit?: { messageHandlers?: { slircCall?: { postMessage: (body: { url: string; title: string }) => void } } };
  open: (url: string, target: string, features: string) => unknown;
}

// Opens a call in the Mac app's dedicated CallWindow when available, or a separate browser popup.
export function openCallWindow(url: string, title: string, win: MacCallHost = window): void {
  const macCall = win.webkit?.messageHandlers?.slircCall;
  if (macCall) { macCall.postMessage({ url, title }); return; }
  win.open(url, "_blank", CALL_WINDOW_FEATURES);
}
export const CALL_OPEN_COOLDOWN_MS = 2500;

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
  cooldownMs?: number;
}

export function createCallPanel(reactive: Reactive, deps: CallPanelDeps) {
  let anchor: HTMLElement | undefined;
  let pending: (() => void) | null = null;
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const cooldownMs = deps.cooldownMs ?? CALL_OPEN_COOLDOWN_MS;

  const panel = reactive({
    ask: "" as "" | "start",
    askName: "",
    opening: {} as Record<string, boolean>,

    isOpening(cardId: string): boolean {
      return !!panel.opening[cardId];
    },

    // Opens a call link: Join/Rejoin on a call card, or the link of a call just started.
    // A brief per-card cooldown keeps a double-click from opening two popups.
    open(url: string, cardId?: string): void {
      if (cardId && panel.opening[cardId]) return;
      // Join on a card stops its click, so the popover's click-outside never sees it.
      if (panel.ask) panel.cancel(false);
      if (cardId) {
        panel.opening[cardId] = true;
        const prior = timers.get(cardId);
        if (prior) clearTimeout(prior);
        timers.set(cardId, setTimeout(() => {
          timers.delete(cardId);
          delete panel.opening[cardId];
        }, cooldownMs));
      }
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
    destroy(): void {
      panel.cancel(false);
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
      for (const key of Object.keys(panel.opening)) delete panel.opening[key];
    },
    placePopover(popover: HTMLElement): void {
      deps.place(popover, anchor);
    },
  });

  return panel;
}

export type CallPanel = ReturnType<typeof createCallPanel>;
