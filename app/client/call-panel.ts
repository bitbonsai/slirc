// The call panel: a DM call from a framable provider runs in an iframe docked on the right (full
// screen on phones) instead of a new tab. One call at a time. The panel follows the DM it was opened
// in; moving to another conversation hides it, the call keeps running, and the header's "In call"
// pill brings it back. Every step that turns on audio or ends it asks first (the confirm popover).
import { callOpensInPanel } from "../shared/calls.ts";

export interface ActiveCall {
  url: string;
  /** The DM's name, for the panel header. */
  name: string;
  /** The conversation the panel shows over; "" while hidden. */
  shownFor: string;
}

export type CallAsk = "" | "start" | "switch" | "close";

// What opening a call link does, given the call already running: a new tab for providers that
// refuse framing, bring the panel back for the same call, ask before replacing another call.
export function callOpenAction(url: string, current: ActiveCall | null): "tab" | "show" | "switch" | "panel" {
  if (!callOpensInPanel(url)) return "tab";
  if (current?.url === url) return "show";
  return current ? "switch" : "panel";
}

type Reactive = <T extends object>(value: T) => T;

export interface CallPanelDeps {
  conversationId: () => string;
  title: () => string;
  /** Where the next call would open, for asking before it replaces this one. */
  nextOpensInPanel: () => boolean;
  openTab: (url: string) => void;
  /** Posts the call link and opens it (slash-commands.ts startCall). */
  start: (topic: string) => Promise<void>;
  nextTick: (callback: () => void) => void;
  place: (popover: HTMLElement | undefined, anchor: HTMLElement | undefined) => void;
  /** The header's headphones button, where /call's question sits. */
  headerButton: () => HTMLElement | undefined;
  /** Focuses the popover's confirm button once it renders. */
  focusConfirm: () => void;
  /** False where a framed call can't get the camera and mic (Mac app builds before 1.0.14). */
  canFrame?: () => boolean;
}

export function createCallPanel(reactive: Reactive, deps: CallPanelDeps) {
  // The button the popover sits under, and what Confirm runs. Plain fields: not rendered.
  let anchor: HTMLElement | undefined;
  let pending: (() => void) | null = null;

  const panel = reactive({
    active: null as ActiveCall | null,
    ask: "" as CallAsk,
    askName: "",

    shown(): boolean {
      return !!panel.active && panel.active.shownFor === deps.conversationId();
    },
    pill(): boolean {
      return !!panel.active && !panel.shown();
    },
    show(): void {
      if (panel.active) panel.active.shownFor = deps.conversationId();
    },
    hide(): void {
      if (panel.active) panel.active.shownFor = "";
    },

    // Opens a call link: Join on a call card, or the link of a call just started.
    open(url: string, name = deps.title()): void {
      // Join on a card stops its click, so the popover's click-outside never sees it.
      if (panel.ask) panel.cancel(false);
      const framed = deps.canFrame?.() ?? true;
      const action = framed ? callOpenAction(url, panel.active) : "tab";
      const place = () => { panel.active = { url, name, shownFor: deps.conversationId() }; };
      if (action === "tab") deps.openTab(url);
      else if (action === "show") panel.show();
      else if (action === "panel") place();
      else confirm("switch", deps.headerButton(), place);
    },

    // The header's headphones button: always asks. /call counts as intent and skips the start
    // question, but still asks before it ends a call already running.
    askStart(button: HTMLElement): void {
      if (panel.active && deps.nextOpensInPanel()) confirm("switch", button, () => switchTo(""));
      else confirm("start", button, () => { void deps.start(""); });
    },
    command(topic: string): void {
      if (panel.active && deps.nextOpensInPanel()) confirm("switch", deps.headerButton(), () => switchTo(topic));
      else void deps.start(topic);
    },

    leave(): void {
      panel.active = null;
      panel.cancel(false);
    },
    // The panel's X ends audio, so it asks. Leave doesn't.
    askClose(button: HTMLElement): void {
      confirm("close", button, () => panel.leave());
    },
    openInBrowser(): void {
      const url = panel.active?.url;
      panel.leave();
      if (url) deps.openTab(url);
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

  // Leaving was just confirmed, so the new call's link opens without asking again.
  function switchTo(topic: string): void {
    panel.active = null;
    void deps.start(topic);
  }

  function confirm(kind: CallAsk, button: HTMLElement | undefined, run: () => void): void {
    anchor = button;
    pending = run;
    panel.askName = kind === "start" ? deps.title() : panel.active?.name ?? "";
    panel.ask = kind;
    deps.nextTick(deps.focusConfirm);
  }

  return panel;
}

export type CallPanel = ReturnType<typeof createCallPanel>;
