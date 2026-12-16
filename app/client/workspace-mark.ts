import { rankMatches } from "../shared/match.ts";

export type WorkspaceMark = { name: string; letter: string; color: string; logo: string; icon: string; iconReady: boolean };

export const WORKSPACE_PALETTE = ["#f5c2e7", "#cba6f7", "#f38ba8", "#eba0ac", "#fab387", "#f9e2af", "#a6e3a1", "#94e2d5", "#89dceb", "#74c7ec", "#89b4fa", "#b4befe"];

const OWN_HOST = "app.slirc.org";
const TENANT_SUFFIX = ".slirc.app";

function hash(text: string): number {
  let value = 0x811c9dc5;
  for (const char of text) value = Math.imul(value ^ char.codePointAt(0)!, 0x01000193);
  return value >>> 0;
}

export function workspaceName(host: string): string {
  const bare = host.trim().toLowerCase().replace(/\.$/, "").replace(/:\d+$/, "");
  if (bare === OWN_HOST) return "Slirc";
  if (bare.endsWith(TENANT_SUFFIX)) return bare.slice(0, -TENANT_SUFFIX.length);
  return bare.split(".")[0] || bare;
}

export const WORKSPACE_ICON_PATH = "/api/workspace-icon?size=64";

export function workspaceIconUrl(origin: string, iconVersion?: string): string {
  if (iconVersion === undefined) return origin + WORKSPACE_ICON_PATH;
  return iconVersion ? `${origin}${WORKSPACE_ICON_PATH}&v=${encodeURIComponent(iconVersion)}` : "";
}

export function workspaceMark(host: string, origin = "https://" + host, iconVersion?: string): WorkspaceMark {
  const name = workspaceName(host);
  const logo = name === "Slirc" ? "/icons/slirc.svg" : "";
  const letter = (name.match(/[\p{L}\p{N}]/u)?.[0] || "?").toUpperCase();
  const icon = logo ? "" : workspaceIconUrl(origin, iconVersion);
  return { name, letter, color: WORKSPACE_PALETTE[hash(name.toLowerCase()) % WORKSPACE_PALETTE.length]!, logo, icon, iconReady: false };
}

export const OPEN_WORKSPACE = "https://app.slirc.org";

const pagePort = () => Boolean((globalThis as { location?: { port?: string } }).location?.port);

export function workspaceOrigin(value: string, ports = pagePort()): string | null {
  let text = String(value || "").trim().toLowerCase();
  if (text.includes("://")) {
    if (!text.startsWith("https://")) return null;
    text = text.slice("https://".length);
  }
  const authority = text.split(/[/?#]/, 1)[0]!;
  const colon = authority.indexOf(":");
  let host = (colon < 0 ? authority : authority.slice(0, colon)).replace(/\.$/, "");
  let port = "";
  if (colon >= 0) {
    const digits = authority.slice(colon + 1);
    if (!ports || !/^\d{1,5}$/.test(digits) || Number(digits) < 1 || Number(digits) > 65535) return null;
    if (Number(digits) !== 443) port = ":" + Number(digits);
  }
  if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/.test(host)) return null;
  if (!host.includes(".")) host += ".slirc.app";
  return "https://" + host + port;
}

export type WorkspaceChoice = WorkspaceMark & { origin: string; host: string; current: boolean; note: string };

const isHostedOrigin = (origin: string) => origin === OPEN_WORKSPACE || origin.endsWith(TENANT_SUFFIX);

export function workspaceChoices(here: string, saved: string[]): WorkspaceChoice[] {
  const row = (origin: string, current: boolean, note = ""): WorkspaceChoice => {
    const host = origin.replace(/^https?:\/\//, "");
    return { ...workspaceMark(host, origin), origin, host, current, note };
  };
  const rows = [row(here, true)];
  for (const value of saved) {
    const origin = workspaceOrigin(value);
    if (origin && !rows.some((item) => item.origin === origin)) rows.push(row(origin, false));
  }
  if (isHostedOrigin(here) && !rows.some((item) => item.origin === OPEN_WORKSPACE)) rows.push(row(OPEN_WORKSPACE, false, "Slirc's own workspace"));
  return rows;
}

export const RAIL_MAX = 2;

export const RAIL_MOTION = { duration: 200, easing: "cubic-bezier(.2,.7,.2,1)" };
export function railWorkspaces<T extends { origin: string; current: boolean }>(rows: T[], expanded: boolean, active: ReadonlySet<string> = new Set(), max = RAIL_MAX): { shown: T[]; peek: T | null; hidden: number; foldable: boolean } {
  if (rows.length <= max) return { shown: rows, peek: null, hidden: 0, foldable: false };
  if (expanded) return { shown: rows, peek: null, hidden: 0, foldable: true };
  const shown = rows.filter((row) => row.current || active.has(row.origin));
  const rest = rows.filter((row) => !shown.includes(row));
  return { shown, peek: rest[0] ?? null, hidden: Math.max(0, rest.length - 1), foldable: rest.length > 0 };
}

export function workspaceActivity(counts: Record<string, number>, here: string): Set<string> {
  return new Set(Object.entries(counts).filter(([origin, count]) => origin !== here && count > 0).map(([origin]) => origin));
}

export function savedWorkspaceCount(rows: WorkspaceChoice[]): number {
  return rows.filter((row) => !row.note).length;
}

export function workspaceRows(here: string, saved: string[], mark: Pick<WorkspaceMark, "icon" | "iconReady">): WorkspaceChoice[] {
  const rows = workspaceChoices(here, saved);
  if (rows[0]) Object.assign(rows[0], { icon: mark.icon, iconReady: mark.iconReady });
  return rows;
}

export type WorkspaceFilter = { rows: WorkspaceChoice[]; open: { origin: string | null; label: string } | null };
export function filterWorkspaces(rows: WorkspaceChoice[], query: string): WorkspaceFilter {
  const typed = String(query || "").trim();
  const text = typed.toLowerCase().replace(/^https:\/\//, "");
  if (!text) return { rows, open: null };

  const ranked = rankMatches(rows, text, (row) => [row.name, row.host]);
  const matches = [...ranked.filter((row) => row.current), ...ranked.filter((row) => !row.current)];
  if (matches.length) return { rows: matches, open: null };
  const origin = workspaceOrigin(typed);
  return { rows: [], open: { origin, label: origin ? origin.slice("https://".length) : typed } };
}

const listHeights = new WeakMap<HTMLElement, number>();
export function animateListHeight(el: HTMLElement, reduce = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches, timing: { duration: number; easing: string } = { duration: 180, easing: "ease-out" }): void {
  const next = el.getBoundingClientRect().height;
  const prev = listHeights.get(el);
  listHeights.set(el, next);
  if (!prev || !next || prev === next || reduce || typeof el.animate !== "function") return;
  el.style.overflow = "hidden";
  const run = el.animate([{ height: prev + "px" }, { height: next + "px" }], timing);
  const done = () => { el.style.overflow = ""; };
  run.onfinish = done;
  run.oncancel = done;
}

export function rowAfterKey(key: string, at: number, count: number): number {
  if (at < 0 || count === 0) return -1;
  if (key === "ArrowDown") return (at + 1) % count;
  if (key === "ArrowUp") return (at + count - 1) % count;
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  return -1;
}

export function installWorkspaceKeys(root: HTMLElement, field: HTMLInputElement): void {
  const rows = () => [...root.querySelectorAll<HTMLElement>(".workspace-row")];
  const focusRow = (row: HTMLElement) => {
    row.classList.add("kb-focus");
    row.addEventListener("blur", () => row.classList.remove("kb-focus"), { once: true });
    row.focus();
  };
  root.addEventListener("focusin", (event) => {
    const all = rows();
    if (!all.includes(event.target as HTMLElement)) return;
    for (const row of all) row.tabIndex = row === event.target ? 0 : -1;
  });
  root.addEventListener("keydown", (event) => {
    if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
    const all = rows();
    const active = root.ownerDocument.activeElement as HTMLElement | null;
    if (event.key === "Tab") {
      const stops = [...root.querySelectorAll<HTMLElement>("button, [href], input, select, textarea, [tabindex]")]
        .filter((el) => !(el as HTMLButtonElement).disabled && el.tabIndex >= 0 && el.getClientRects().length > 0);
      if (!stops.length) return;
      const at = stops.indexOf(active!);
      const step = event.shiftKey ? -1 : 1;
      const target = stops[at < 0 ? (step === 1 ? 0 : stops.length - 1) : (at + step + stops.length) % stops.length]!;
      event.preventDefault();
      if (all.includes(target)) focusRow(target);
      else target.focus();
      return;
    }
    if (active === field && (event.key === "ArrowDown" || event.key === "ArrowUp") && all.length) {
      event.preventDefault();
      focusRow(event.key === "ArrowDown" ? all[0]! : all[all.length - 1]!);
      return;
    }
    const at = all.indexOf(active!);
    if (at < 0) return;
    const next = rowAfterKey(event.key, at, all.length);
    if (next >= 0) {
      event.preventDefault();
      focusRow(all[next]!);
    } else if (event.key.length === 1 && event.key !== " " && !field.disabled) {
      field.focus();
    }
  });
}
