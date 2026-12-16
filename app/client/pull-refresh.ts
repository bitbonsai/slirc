export const PULL_THRESHOLD = 64;

export const PULL_MAX = 96;

export const PULL_HOLD = 52;

export const EDGE_GUARD = 24;

const SLOP = 8;

export const DONE_MS = 260;
export const RESULT_MS = 1400;

export type PullResult = "current" | "offline" | "failed";
export type PullState = "idle" | "pulling" | "refreshing" | PullResult;

export function pullOffset(dy: number): number {
  if (!(dy > 0)) return 0;
  return PULL_MAX * (1 - Math.exp(-dy / 105));
}

export function pullLabel(state: PullState): string {
  if (state === "offline") return "You're offline";
  if (state === "failed") return "Couldn't reach Slirc";
  return "";
}

interface Scroller {
  scrollTop: number;
  addEventListener(type: string, listener: (event: any) => void, options?: AddEventListenerOptions): void;
  removeEventListener(type: string, listener: (event: any) => void, options?: EventListenerOptions): void;
}

export interface PullGestureDeps {
  scroller: Scroller;
  refresh: () => Promise<PullResult>;

  enabled: () => boolean;
  render: (state: PullState, offset: number) => void;

  width?: () => number;

  typing?: () => boolean;
  wait?: (ms: number) => Promise<void>;
}

export function createPullGesture(deps: PullGestureDeps) {
  const width = deps.width ?? (() => globalThis.innerWidth ?? 0);
  const wait = deps.wait ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  let state: PullState = "idle";
  let start: { x: number; y: number } | null = null;
  let engaged = false;
  let offset = 0;

  const set = (next: PullState, value: number): void => { state = next; offset = value; deps.render(next, value); };
  const reset = (): void => { start = null; engaged = false; };

  function touchstart(event: TouchEvent): void {
    reset();
    if (state !== "idle" || !deps.enabled() || event.touches.length !== 1) return;
    if (deps.scroller.scrollTop > 0 || deps.typing?.()) return;
    const touch = event.touches[0]!;
    if (touch.clientX < EDGE_GUARD || touch.clientX > width() - EDGE_GUARD) return;
    start = { x: touch.clientX, y: touch.clientY };
  }

  function touchmove(event: TouchEvent): void {
    if (!start || event.touches.length !== 1) { if (engaged) cancel(); return; }
    const touch = event.touches[0]!;
    const dx = touch.clientX - start.x;
    const dy = touch.clientY - start.y;
    if (!engaged) {
      if (Math.abs(dx) < SLOP && Math.abs(dy) < SLOP) return;

      if (dy <= 0 || Math.abs(dx) > dy || deps.scroller.scrollTop > 0) { start = null; return; }
      engaged = true;
    }

    if (event.cancelable) event.preventDefault();
    set("pulling", pullOffset(dy));
  }

  function touchend(): void {
    const pulled = engaged ? offset : 0;
    reset();
    if (state !== "pulling") return;
    if (pulled >= PULL_THRESHOLD) void run();
    else set("idle", 0);
  }

  function cancel(): void {
    reset();
    if (state === "pulling") set("idle", 0);
  }

  async function run(): Promise<void> {
    set("refreshing", PULL_HOLD);
    let result: PullResult;
    try { result = await deps.refresh(); } catch { result = "failed"; }
    set(result, PULL_HOLD);
    await wait(result === "current" ? DONE_MS : RESULT_MS);
    set("idle", 0);
  }

  deps.scroller.addEventListener("touchstart", touchstart, { passive: true });
  deps.scroller.addEventListener("touchmove", touchmove, { passive: false });
  deps.scroller.addEventListener("touchend", touchend, { passive: true });
  deps.scroller.addEventListener("touchcancel", cancel, { passive: true });
  return {
    state: () => state,
    destroy(): void {
      deps.scroller.removeEventListener("touchstart", touchstart);
      deps.scroller.removeEventListener("touchmove", touchmove);
      deps.scroller.removeEventListener("touchend", touchend);
      deps.scroller.removeEventListener("touchcancel", cancel);
    },
  };
}

export function pullRefreshComponent(target: "list" | "chat", deps: { refresh: () => Promise<PullResult>; enabled: () => boolean }) {
  let gesture: ReturnType<typeof createPullGesture> | null = null;
  return {
    pullState: "idle" as PullState,
    pullOffset: 0,
    init(this: any): void {
      const el = this.$el as HTMLElement;
      const scroller = target === "chat" ? el.closest<HTMLElement>(".chat") : el.parentElement?.querySelector<HTMLElement>(".mobile-screen-body");
      if (!scroller) return;
      gesture = createPullGesture({
        scroller,
        refresh: deps.refresh,
        enabled: deps.enabled,
        typing: () => !!document.activeElement?.closest?.(".composer"),
        render: (state, offset) => { this.pullState = state; this.pullOffset = offset; },
      });
    },
    destroy(): void { gesture?.destroy(); gesture = null; },
    pullLabel(this: any): string { return pullLabel(this.pullState); },
    pullArmed(this: any): boolean { return this.pullState === "pulling" && this.pullOffset >= PULL_THRESHOLD; },
    pullStyle(this: any): string {
      return `--pull: ${this.pullOffset.toFixed(1)}px; --pull-progress: ${Math.min(this.pullOffset / PULL_THRESHOLD, 1).toFixed(3)}`;
    },
  };
}
