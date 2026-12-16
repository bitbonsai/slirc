import { workspaceOrigin } from "@client/workspace-mark.ts";

export const WORKSPACE_LIST_KEY = "slirc.workspaces";
export const MAX_WORKSPACES = 20;
const MAX_REMOVED = 50;
const MAX_FRAGMENT = 2048;
const PREFIX = "#workspaces=";
const ORDER_ITEM = "order=";
export const WORKSPACE_ORDER_KEY = "slirc.workspaceOrder";
const MAX_ORDER = MAX_WORKSPACES + 2;

type Store = Pick<Storage, "getItem" | "setItem">;
export type WorkspaceList = { saved: Record<string, number>; removed: Record<string, number> };

const storage = (): Store | null => { try { return typeof localStorage === "undefined" ? null : localStorage; } catch { return null; } };

function validTime(value: unknown, now: number): number | null {
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? Math.min(value, now) : null;
}

function newest(record: Record<string, number>, max: number): Record<string, number> {
  return Object.fromEntries(Object.entries(record).sort((a, b) => b[1] - a[1]).slice(0, max));
}

function clean(record: unknown, max: number, now: number): Record<string, number> {
  const out: Record<string, number> = {};
  if (!record || typeof record !== "object") return out;
  for (const [key, value] of Object.entries(record)) {
    const origin = workspaceOrigin(key);
    const at = validTime(value, now);
    if (origin && origin === key && at) out[origin] = at;
  }
  return newest(out, max);
}

export function readWorkspaceList(store: Store | null = storage(), now = Date.now()): WorkspaceList {
  let raw: unknown = null;
  try { raw = JSON.parse(store?.getItem(WORKSPACE_LIST_KEY) || "null"); } catch { }
  const value = (raw && typeof raw === "object" ? raw : {}) as Partial<WorkspaceList>;
  return { saved: clean(value.saved, MAX_WORKSPACES, now), removed: clean(value.removed, MAX_REMOVED, now) };
}

function writeWorkspaceList(list: WorkspaceList, store: Store | null): void {
  try { store?.setItem(WORKSPACE_LIST_KEY, JSON.stringify({ saved: newest(list.saved, MAX_WORKSPACES), removed: newest(list.removed, MAX_REMOVED) })); } catch { }
}

const bare = (origin: string) => origin.replace(/^https:\/\//, "");
export function encodeWorkspaces(saved: Record<string, number>, order: readonly string[] = []): string {
  const items = Object.entries(newest(saved, MAX_WORKSPACES)).map(([origin, at]) => bare(origin) + ":" + at);
  if (order.length) items.push(ORDER_ITEM + order.slice(0, MAX_ORDER).map(bare).join("|"));
  return items.join(",");
}

export function decodeWorkspaceOrder(text: string): string[] {
  if (text.length > MAX_FRAGMENT) return [];
  const item = text.split(",").find((part) => part.startsWith(ORDER_ITEM));
  if (!item) return [];
  return cleanOrder(item.slice(ORDER_ITEM.length).split("|").map((host) => "https://" + host));
}

function cleanOrder(value: unknown): string[] {
  const out: string[] = [];
  if (!Array.isArray(value)) return out;
  for (const item of value) {
    const origin = typeof item === "string" ? workspaceOrigin(item) : null;
    if (origin && origin === item && !out.includes(origin)) out.push(origin);
  }
  return out.slice(0, MAX_ORDER);
}

export function readWorkspaceOrder(store: Pick<Storage, "getItem"> | null = storage()): string[] {
  try { return cleanOrder(JSON.parse(store?.getItem(WORKSPACE_ORDER_KEY) || "null")); } catch { return []; }
}

export function writeWorkspaceOrder(order: readonly string[], store: Pick<Storage, "setItem"> | null = storage()): void {
  try { store?.setItem(WORKSPACE_ORDER_KEY, JSON.stringify(cleanOrder([...order]))); } catch { }
}

export function decodeWorkspaces(text: string, now = Date.now()): Record<string, number> {
  const out: Record<string, number> = {};
  if (text.length > MAX_FRAGMENT) return out;
  for (const item of text.split(",").slice(0, MAX_WORKSPACES)) {
    const cut = item.lastIndexOf(":");
    if (cut <= 0 || !/^\d{1,16}$/.test(item.slice(cut + 1))) continue;
    const host = item.slice(0, cut);
    const origin = workspaceOrigin(host);
    const at = validTime(Number(item.slice(cut + 1)), now);
    if (origin && origin === "https://" + host && at) out[origin] = Math.max(out[origin] ?? 0, at);
  }
  return out;
}

const slircOrigin = (origin: string) => origin === "https://app.slirc.org" || origin.endsWith(".slirc.app");

export function mergeWorkspaces(list: WorkspaceList, incoming: Record<string, number>, here?: string): WorkspaceList {
  const trustHosted = !here || slircOrigin(here);
  const saved = { ...list.saved };
  for (const [origin, at] of Object.entries(incoming)) {
    if (list.removed[origin] || !((trustHosted && slircOrigin(origin)) || list.saved[origin])) continue;
    saved[origin] = Math.max(saved[origin] ?? 0, at);
  }
  return { saved: newest(saved, MAX_WORKSPACES), removed: list.removed };
}

function touch(list: WorkspaceList, origin: string, now: number): WorkspaceList {
  const removed = { ...list.removed };
  delete removed[origin];
  return { saved: newest({ ...list.saved, [origin]: now }, MAX_WORKSPACES), removed };
}

type Here = Pick<Location, "hash" | "pathname" | "search" | "origin">;
type Hist = Pick<History, "replaceState" | "state">;

export function takeCarriedWorkspaces(loc: Here = location, hist: Hist | null = typeof history === "undefined" ? null : history, store: Store | null = storage(), now = Date.now()): void {
  let list = readWorkspaceList(store, now);
  if (loc.hash.startsWith(PREFIX)) {
    let text = "";
    try { text = decodeURIComponent(loc.hash.slice(PREFIX.length)); } catch { }
    list = mergeWorkspaces(list, decodeWorkspaces(text, now), loc.origin);
    const order = decodeWorkspaceOrder(text).filter((origin) => list.saved[origin] || origin === loc.origin);
    if (order.length) writeWorkspaceOrder(order, store);
    try { hist?.replaceState(hist.state, "", loc.pathname + loc.search); } catch { }
  }
  const here = workspaceOrigin(loc.origin);
  if (here === loc.origin) list = touch(list, here, now);
  writeWorkspaceList(list, store);
}

export function savedWorkspaces(here: string = location.origin, store: Store | null = storage(), now = Date.now()): string[] {
  const { saved } = readWorkspaceList(store, now);
  return Object.keys(newest(saved, MAX_WORKSPACES)).filter((origin) => origin !== here);
}

export function workspaceLink(target: string, here: string = location.origin, store: Store | null = storage(), now = Date.now()): string {
  let list = touch(readWorkspaceList(store, now), target, now);
  if (workspaceOrigin(here) === here) list = { ...list, saved: { ...list.saved, [here]: now } };
  writeWorkspaceList(list, store);
  const { [target]: _skip, ...rest } = list.saved;
  const carried = encodeWorkspaces(rest, readWorkspaceOrder(store));
  return target + "/" + (carried ? PREFIX + carried : "");
}

export const RAIL_EXPANDED_KEY = "slirc.railExpanded";
export function readRailExpanded(store: Pick<Storage, "getItem"> | null = storage()): boolean {
  try { return store?.getItem(RAIL_EXPANDED_KEY) === "1"; } catch { return false; }
}
export function writeRailExpanded(open: boolean, store: Pick<Storage, "setItem"> | null = storage()): void {
  try { store?.setItem(RAIL_EXPANDED_KEY, open ? "1" : "0"); } catch { }
}

export function forgetWorkspace(origin: string, store: Store | null = storage(), now = Date.now()): void {
  const list = readWorkspaceList(store, now);
  const saved = { ...list.saved };
  delete saved[origin];
  writeWorkspaceList({ saved, removed: { ...list.removed, [origin]: now } }, store);
}
