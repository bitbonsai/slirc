// The instance rail's own order. Dragging a workspace tile, or Alt+Up and Alt+Down on one, moves it,
// and the rail and the workspace dialog keep that order from then on instead of putting this
// workspace first. A workspace the order doesn't name yet goes after the ones it does, so a new one
// lands at the end. The drag follows the channel list's (channel-order.ts): a few pixels before it
// starts, so a click still switches; a faded copy follows the pointer; and the click that ends a
// drag doesn't switch. The browser keeps the order in localStorage and carries it to the next origin
// (workspace-list.ts); the Mac app keeps it with its saved workspaces (native-shell.ts).
import { orderChannels, targetDragIndex, type VerticalRect } from "@client/channel-order.ts";
import { workspaceOrigin } from "@client/workspace-mark.ts";

export function orderWorkspaces<T extends { origin: string }>(rows: readonly T[], order: readonly string[]): T[] {
  return orderChannels(rows, order.map((value) => workspaceOrigin(value) ?? value), (row) => row.origin);
}

// Moves visible[from] to where visible[to] sits, inside the full order. Rows the folded rail hides
// keep their places.
export function moveWorkspace(all: readonly string[], visible: readonly string[], from: number, to: number): string[] {
  if (from === to || from < 0 || to < 0 || from >= visible.length || to >= visible.length) return [...all];
  const id = visible[from]!;
  const target = visible[to]!;
  const next = all.filter((origin) => origin !== id);
  const at = next.indexOf(target);
  if (at < 0 || !all.includes(id)) return [...all];
  next.splice(to > from ? at + 1 : at, 0, id);
  return next;
}

export interface RailDragDeps {
  // The draggable tiles on the rail now, top to bottom, and every row in order.
  visible: () => readonly string[];
  all: () => readonly string[];
  setOrder: (origins: string[]) => void;
  saveOrder: (origins: readonly string[]) => void;
  nextTick: (callback: () => void) => unknown;
  onStart?: () => void;
  queryItems?: () => readonly HTMLElement[];
}

export interface RailDragState {
  draggingOrigin: string;
  pointerDown: (event: PointerEvent, origin: string) => void;
  consumeClick: () => boolean;
  keydown: (event: KeyboardEvent, origin: string) => void;
  reset: () => void;
}

const DRAG_THRESHOLD_PX = 5;

export function createRailDrag(reactive: <T extends object>(value: T) => T, deps: RailDragDeps): RailDragState {
  let pending: { origin: string; pointerId: number; startY: number; moved: boolean; tile: HTMLElement | null } | null = null;
  let ghost: HTMLElement | null = null;
  let ghostOffsetY = 0;
  let ghostHeight = 0;
  let suppressClick = false;
  let suppressTimer: ReturnType<typeof setTimeout> | null = null;

  const queryItems = deps.queryItems ?? (() => [...document.querySelectorAll<HTMLElement>(".instance-rail-list > .instance-rail-item[data-origin]")]);

  function removeGhost(): void {
    ghost?.remove();
    ghost = null;
  }

  function positionGhost(clientY: number, rects: readonly VerticalRect[]): void {
    if (!ghost) return;
    let y = clientY - ghostOffsetY;
    if (rects.length > 0) {
      const first = rects[0]!;
      const last = rects[rects.length - 1]!;
      y = Math.max(first.top, Math.min(Math.max(first.top, last.top + last.height - ghostHeight), y));
    }
    ghost.style.transform = `translate3d(0, ${Math.round(y)}px, 0)`;
  }

  function mountGhost(tile: HTMLElement | null, startY: number, clientY: number, rects: readonly VerticalRect[]): void {
    if (!tile || typeof document === "undefined" || !document.body || typeof tile.cloneNode !== "function") return;
    const rect = tile.getBoundingClientRect();
    ghostOffsetY = startY - rect.top;
    ghostHeight = rect.height;
    const clone = tile.cloneNode(true) as HTMLElement;
    clone.querySelectorAll(".instance-rail-unread").forEach((el) => el.remove());
    clone.classList.remove("is-dragging");
    clone.classList.add("instance-rail-drag-ghost");
    clone.removeAttribute("data-origin");
    clone.setAttribute("x-ignore", "");
    clone.setAttribute("aria-hidden", "true");
    clone.style.left = `${rect.left}px`;
    clone.style.width = `${rect.width}px`;
    clone.style.height = `${rect.height}px`;
    document.body.appendChild(clone);
    ghost = clone;
    positionGhost(clientY, rects);
  }

  function detach(): void {
    window.removeEventListener("pointermove", onPointerMove);
    window.removeEventListener("pointerup", onPointerEnd);
    window.removeEventListener("pointercancel", onPointerEnd);
    window.removeEventListener("blur", finishDrag);
  }

  function finishDrag(): void {
    detach();
    removeGhost();
    const wasActive = !!state.draggingOrigin;
    const didMove = pending?.moved === true;
    pending = null;
    if (!wasActive) return;
    state.draggingOrigin = "";
    if (didMove) deps.saveOrder(deps.all());
    suppressClick = true;
    if (suppressTimer !== null) clearTimeout(suppressTimer);
    suppressTimer = setTimeout(() => { suppressClick = false; suppressTimer = null; }, 0);
  }

  function onPointerMove(event: PointerEvent): void {
    if (!pending || event.pointerId !== pending.pointerId) return;
    const elements = queryItems();
    const rects = elements.map((el) => el.getBoundingClientRect());
    if (!state.draggingOrigin) {
      if (Math.abs(event.clientY - pending.startY) < DRAG_THRESHOLD_PX) return;
      if (deps.visible().length < 2) { finishDrag(); return; }
      state.draggingOrigin = pending.origin;
      deps.onStart?.();
      mountGhost(pending.tile, pending.startY, event.clientY, rects);
    } else {
      positionGhost(event.clientY, rects);
    }
    const visible = deps.visible();
    const from = visible.indexOf(pending.origin);
    if (from < 0) { finishDrag(); return; }
    if (elements.length !== visible.length) return;
    const to = targetDragIndex(event.clientY, from, rects);
    if (to !== from) {
      deps.setOrder(moveWorkspace(deps.all(), visible, from, to));
      pending.moved = true;
    }
  }

  function onPointerEnd(event: PointerEvent): void {
    if (!pending || event.pointerId !== pending.pointerId) return;
    finishDrag();
  }

  function pointerDown(event: PointerEvent, origin: string): void {
    if (event.button !== 0 || event.pointerType === "touch") return;
    if (!deps.visible().includes(origin) || deps.visible().length < 2) return;
    detach();
    removeGhost();
    pending = { origin, pointerId: event.pointerId, startY: event.clientY, moved: false, tile: (event.currentTarget as HTMLElement | null) ?? null };
    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerEnd);
    window.addEventListener("pointercancel", onPointerEnd);
    window.addEventListener("blur", finishDrag);
  }

  function consumeClick(): boolean {
    if (!suppressClick) return false;
    suppressClick = false;
    if (suppressTimer !== null) { clearTimeout(suppressTimer); suppressTimer = null; }
    return true;
  }

  function keydown(event: KeyboardEvent, origin: string): void {
    if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.isComposing) return;
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
    const visible = deps.visible();
    const from = visible.indexOf(origin);
    if (from < 0 || visible.length < 2) return;
    const to = from + (event.key === "ArrowUp" ? -1 : 1);
    event.preventDefault();
    if (to < 0 || to >= visible.length) return;
    const next = moveWorkspace(deps.all(), visible, from, to);
    deps.setOrder(next);
    deps.saveOrder(next);
    void deps.nextTick(() => { queryItems().find((el) => el.getAttribute("data-origin") === origin)?.focus(); });
  }

  function reset(): void {
    detach();
    removeGhost();
    pending = null;
    state.draggingOrigin = "";
    suppressClick = false;
    if (suppressTimer !== null) { clearTimeout(suppressTimer); suppressTimer = null; }
  }

  const state = reactive<RailDragState>({ draggingOrigin: "", pointerDown, consumeClick, keydown, reset });
  return state;
}
