// The instance rail's own order: sorting rows by it, moving one tile, and the drag that does it.
import { afterEach, expect, test } from "bun:test";
import { createRailDrag, moveWorkspace, orderWorkspaces } from "../client/workspace-order.ts";
import { railWorkspaces, workspaceRows } from "../client/workspace-mark.ts";

// Self-hosted origins, so the rows don't add the app.slirc.org offer a hosted workspace gets.
const A = "https://a.example.org", B = "https://b.example.org", C = "https://c.example.org", D = "https://d.example.org";
const mark = { icon: "", iconReady: false };
const originalWindow = globalThis.window;
const originalDocument = globalThis.document;

afterEach(() => {
  if (originalWindow === undefined) delete (globalThis as Record<string, unknown>).window;
  else globalThis.window = originalWindow;
  if (originalDocument === undefined) delete (globalThis as Record<string, unknown>).document;
  else globalThis.document = originalDocument;
});

function fakeWindow() {
  const listeners = new Map<string, Set<(event: any) => void>>();
  const win = {
    addEventListener(type: string, fn: (event: any) => void) { let set = listeners.get(type); if (!set) { set = new Set(); listeners.set(type, set); } set.add(fn); },
    removeEventListener(type: string, fn: (event: any) => void) { listeners.get(type)?.delete(fn); },
    emit(type: string, event: any) { for (const fn of [...(listeners.get(type) ?? [])]) fn(event); },
    listenerCount(type: string) { return listeners.get(type)?.size ?? 0; },
  };
  globalThis.window = win as unknown as Window & typeof globalThis;
  return win;
}

const origins = (rows: { origin: string }[]) => rows.map((row) => row.origin);

test("a saved order keeps this workspace where it was put, and a new workspace goes last", () => {
  // Without an order this workspace comes first, as before.
  expect(origins(orderWorkspaces(workspaceRows(C, [A, B], mark), []))).toEqual([C, A, B]);
  // With one, switching to C or loading again doesn't move C to the top.
  expect(origins(orderWorkspaces(workspaceRows(C, [A, B], mark), [A, B, C]))).toEqual([A, B, C]);
  expect(origins(orderWorkspaces(workspaceRows(A, [B, C], mark), [B, C, A]))).toEqual([B, C, A]);
  // D isn't in the order yet, so it lands after the ones that are, without moving them.
  expect(origins(orderWorkspaces(workspaceRows(D, [A, B, C], mark), [B, A, C]))).toEqual([B, A, C, D]);
});

test("the folded rail and the dialog follow the order, and a busy workspace still shows", () => {
  const rows = orderWorkspaces(workspaceRows(C, [A, B, D], mark), [A, B, C, D]);
  const folded = railWorkspaces(rows, false);
  expect(origins(folded.shown)).toEqual([C]);
  expect(folded.peek?.origin).toBe(A);
  const busy = railWorkspaces(rows, false, new Set([D]));
  expect(origins(busy.shown)).toEqual([C, D]);
  expect(origins(railWorkspaces(rows, true).shown)).toEqual([A, B, C, D]);
});

test("moving a tile puts it where the other tile sat and leaves hidden rows alone", () => {
  expect(moveWorkspace([A, B, C, D], [A, B, C, D], 3, 1)).toEqual([A, D, B, C]);
  expect(moveWorkspace([A, B, C, D], [A, B, C, D], 0, 2)).toEqual([B, C, A, D]);
  // Folded, only B and D show: swapping them keeps A and C in place.
  expect(moveWorkspace([A, B, C, D], [B, D], 1, 0)).toEqual([A, D, B, C]);
  expect(moveWorkspace([A, B, C, D], [B, D], 0, 1)).toEqual([A, C, D, B]);
  expect(moveWorkspace([A, B], [A, B], 1, 1)).toEqual([A, B]);
  expect(moveWorkspace([A, B], [A, B], 0, 5)).toEqual([A, B]);
});

function railSetup(start: string[]) {
  let all = [...start];
  const saved: string[][] = [];
  let focused = "";
  let started = 0;
  const queryItems = () => all.map((origin, i) => ({
    getAttribute: (name: string) => (name === "data-origin" ? origin : null),
    getBoundingClientRect: () => ({ top: 100 + i * 44, height: 44 }),
    focus: () => { focused = origin; },
  })) as unknown as HTMLElement[];
  const drag = createRailDrag((v) => v, {
    visible: () => all,
    all: () => all,
    setOrder: (next) => { all = next; },
    saveOrder: (next) => { saved.push([...next]); },
    nextTick: (cb) => { cb(); },
    onStart: () => { started++; },
    queryItems,
  });
  return { drag, saved, order: () => all, focused: () => focused, started: () => started };
}

const press = (id: number, y: number, extra: Record<string, unknown> = {}) => ({ button: 0, pointerType: "mouse", pointerId: id, clientY: y, ...extra }) as unknown as PointerEvent;
const alt = (key: string, prevent: () => void = () => {}) => ({ key, altKey: true, ctrlKey: false, metaKey: false, shiftKey: false, isComposing: false, preventDefault: prevent }) as unknown as KeyboardEvent;

test("a click still switches; a drag reorders live, saves once on drop and swallows its click", () => {
  const win = fakeWindow();
  const rail = railSetup([A, B, C]);

  rail.drag.pointerDown(press(1, 120), A);
  win.emit("pointermove", { pointerId: 1, clientY: 123 });
  win.emit("pointerup", { pointerId: 1 });
  expect(rail.drag.draggingOrigin).toBe("");
  expect(rail.drag.consumeClick()).toBe(false);
  expect(rail.saved).toEqual([]);

  // C (top 188) dragged up past A's middle (122).
  rail.drag.pointerDown(press(2, 205), C);
  win.emit("pointermove", { pointerId: 2, clientY: 195 });
  expect(rail.drag.draggingOrigin).toBe(C);
  expect(rail.started()).toBe(1);
  win.emit("pointermove", { pointerId: 2, clientY: 110 });
  expect(rail.order()).toEqual([C, A, B]);
  expect(rail.saved).toEqual([]);
  win.emit("pointerup", { pointerId: 2 });
  expect(rail.saved).toEqual([[C, A, B]]);
  expect(rail.drag.consumeClick()).toBe(true);
  expect(win.listenerCount("pointermove")).toBe(0);
});

test("touch, other buttons and a single workspace never start a drag", () => {
  const win = fakeWindow();
  const rail = railSetup([A, B]);
  rail.drag.pointerDown(press(1, 120, { pointerType: "touch" }), A);
  rail.drag.pointerDown(press(2, 120, { button: 2 }), A);
  expect(win.listenerCount("pointermove")).toBe(0);

  const one = railSetup([A]);
  one.drag.pointerDown(press(3, 120), A);
  expect(win.listenerCount("pointermove")).toBe(0);
  one.drag.keydown(alt("ArrowDown"), A);
  expect(one.saved).toEqual([]);
});

test("Alt+Up and Alt+Down move the tile, save at once and keep focus on it", () => {
  fakeWindow();
  const rail = railSetup([A, B, C]);
  let prevented = 0;
  rail.drag.keydown(alt("ArrowDown", () => { prevented++; }), A);
  expect(rail.order()).toEqual([B, A, C]);
  expect(rail.saved).toEqual([[B, A, C]]);
  expect(rail.focused()).toBe(A);
  rail.drag.keydown(alt("ArrowUp", () => { prevented++; }), B);
  expect(rail.order()).toEqual([B, A, C]);
  expect(prevented).toBe(2);
  expect(rail.saved).toHaveLength(1);
});

test("the ghost follows the pointer within the rail and goes on drop", () => {
  const win = fakeWindow();
  const body: unknown[] = [];
  globalThis.document = { body: { appendChild(el: unknown) { body.push(el); return el; } } } as unknown as Document;
  const classes = new Set<string>(["instance-rail-item", "is-dragging"]);
  const clone = {
    style: {} as Record<string, string>,
    classList: { remove(name: string) { classes.delete(name); }, add(name: string) { classes.add(name); } },
    setAttribute() {}, removeAttribute() {},
    querySelectorAll: () => [],
    remove() { body.splice(body.indexOf(clone), 1); },
  };
  const tile = { getBoundingClientRect: () => ({ left: 0, top: 144, width: 56, height: 44 }), cloneNode: () => clone };
  const rail = railSetup([A, B, C]);
  rail.drag.pointerDown(press(1, 160, { currentTarget: tile }), B);
  win.emit("pointermove", { pointerId: 1, clientY: 170 });
  expect(body).toHaveLength(1);
  expect(classes.has("instance-rail-drag-ghost")).toBe(true);
  expect(classes.has("is-dragging")).toBe(false);
  win.emit("pointermove", { pointerId: 1, clientY: -500 });
  expect(clone.style.transform).toBe("translate3d(0, 100px, 0)");
  win.emit("pointerup", { pointerId: 1 });
  expect(body).toHaveLength(0);
});
