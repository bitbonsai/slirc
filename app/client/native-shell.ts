import { workspaceOrigin } from "@client/workspace-mark.ts";

type Win = {
  webkit?: { messageHandlers?: { slircSwitchWorkspace?: { postMessage: (body: unknown) => void }; slircNotify?: { postMessage: (body: unknown) => Promise<unknown> }; slircUnread?: { postMessage: (body: unknown) => void }; slircReorderWorkspaces?: { postMessage: (body: unknown) => void } } };
  location?: { assign: (url: string) => void };
  SlircShellInfo?: { version?: unknown; build?: unknown; platform?: unknown };
  SlircWorkspaces?: unknown;
  SlircUnread?: unknown;
  addEventListener?: (type: string, listener: () => void) => void;
  removeEventListener?: (type: string, listener: () => void) => void;
  SlircOpenWorkspaces?: () => boolean;
  Capacitor?: {
    isNativePlatform?: () => boolean;
    getPlatform?: () => string;
    isPluginAvailable?: (name: string) => boolean;
    Plugins?: { SlircShell?: { ready?: () => Promise<unknown>; switchWorkspace?: (options?: { link: string }) => Promise<unknown>; workspaces?: () => Promise<{ workspaces?: unknown }>;
      notificationStatus?: () => Promise<unknown>; enableNotifications?: () => Promise<unknown> } };
  };
};

function iosShell(win: Win): boolean {
  return !!win.Capacitor?.isNativePlatform?.() && !!win.Capacitor?.isPluginAvailable?.("SlircShell");
}

export function inIosApp(win: Win = globalThis as Win): boolean {
  return !!win.Capacitor?.isNativePlatform?.();
}

export function shellOwnsStart(win: Win = globalThis as Win): boolean {
  return iosShell(win) && typeof win.Capacitor?.Plugins?.SlircShell?.ready === "function";
}

export function shellReady(win: Win = globalThis as Win): void {
  if (shellOwnsStart(win)) void win.Capacitor?.Plugins?.SlircShell?.ready?.().catch(() => {});
}

function macShell(win: Win): boolean {
  return typeof win.webkit?.messageHandlers?.slircSwitchWorkspace?.postMessage === "function";
}

export function inMacApp(win: Win = globalThis as Win): boolean {
  const handlers = win.webkit?.messageHandlers as Record<string, unknown> | undefined;
  return !!handlers && ("slircShell" in handlers || "slircSwitchWorkspace" in handlers);
}

export function canSwitchWorkspace(win: Win = globalThis as Win): boolean {
  return iosShell(win) || macShell(win);
}

export async function switchWorkspace(win: Win = globalThis as Win): Promise<void> {
  if (iosShell(win)) await win.Capacitor?.Plugins?.SlircShell?.switchWorkspace?.();
  else if (macShell(win)) win.webkit?.messageHandlers?.slircSwitchWorkspace?.postMessage(null);
}

export function signedOut(win: Win = globalThis as Win): void {
  if (macShell(win)) win.webkit?.messageHandlers?.slircSwitchWorkspace?.postMessage({ signedOut: true });
}

export function shellVersion(win: Win = globalThis as Win): string | null {
  const info = win.SlircShellInfo;
  if (typeof info?.version !== "string" || typeof info?.build !== "string") return null;
  const label = info.platform === "android" ? "Android" : "iOS";
  return `${label} ${info.version} (${info.build})`;
}

export function aboutLabel(clientVersion: string, shell: string | null): string {
  const build = /^[0-9a-f]{6,40}$/.test(clientVersion) ? `build ${clientVersion.slice(0, 7)}` : "";
  return ["Slirc 2", build, shell].filter(Boolean).join(" · ");
}

export async function openWorkspaceLink(url: string, win: Win = globalThis as Win): Promise<void> {
  if (iosShell(win)) await win.Capacitor?.Plugins?.SlircShell?.switchWorkspace?.({ link: url });
  else win.location?.assign(url);
}

export async function shellWorkspaces(win: Win = globalThis as Win): Promise<string[]> {
  const strings = (value: unknown) => Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
  if (iosShell(win)) return strings((await win.Capacitor?.Plugins?.SlircShell?.workspaces?.().catch(() => null))?.workspaces);
  return strings(win.SlircWorkspaces);
}

export function shellOrdersWorkspaces(win: Win = globalThis as Win): boolean {
  return typeof win.webkit?.messageHandlers?.slircReorderWorkspaces?.postMessage === "function";
}

export function saveShellWorkspaceOrder(order: readonly string[], win: Win = globalThis as Win): boolean {
  if (!shellOrdersWorkspaces(win)) return false;
  win.webkit?.messageHandlers?.slircReorderWorkspaces?.postMessage({ order: [...order] });
  return true;
}

export function watchShellWorkspaces(onChange: () => void, win: Win = globalThis as Win): () => void {
  win.addEventListener?.("slirc-workspaces", onChange);
  return () => win.removeEventListener?.("slirc-workspaces", onChange);
}

export function shellListsWorkspaces(win: Win = globalThis as Win): boolean {
  if (iosShell(win)) return typeof win.Capacitor?.Plugins?.SlircShell?.workspaces === "function";
  if (macShell(win)) return Array.isArray(win.SlircWorkspaces);
  return true;
}

export function reportUnread(count: number, win: Win = globalThis as Win): void {
  const handler = win.webkit?.messageHandlers?.slircUnread;
  if (typeof handler?.postMessage === "function") handler.postMessage({ count: Math.max(0, Math.floor(count) || 0) });
}

export function readWorkspaceUnread(value: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  if (!value || typeof value !== "object") return out;
  for (const [key, count] of Object.entries(value)) {
    const origin = workspaceOrigin(key);
    if (origin && origin === key && typeof count === "number" && Number.isFinite(count) && count > 0) out[origin] = Math.floor(count);
  }
  return out;
}

export function watchWorkspaceUnread(onChange: (counts: Record<string, number>) => void, win: Win = globalThis as Win): () => void {
  const read = () => onChange(readWorkspaceUnread(win.SlircUnread));
  read();
  win.addEventListener?.("slirc-unread", read);
  return () => win.removeEventListener?.("slirc-unread", read);
}

type DialogUi = { authenticated: boolean; workspaceDialog: boolean; openWorkspaces: () => void };
export function exposeWorkspaceDialog(ui: DialogUi, win: Win = globalThis as Win): () => void {
  const open = () => {
    if (!ui.authenticated || !shellListsWorkspaces(win)) return false;
    if (!ui.workspaceDialog) ui.openWorkspaces();
    return true;
  };
  win.SlircOpenWorkspaces = open;
  return () => { if (win.SlircOpenWorkspaces === open) delete win.SlircOpenWorkspaces; };
}

export async function openWorkspace(origin: string, win: Win = globalThis as Win, browserLink = origin + "/"): Promise<void> {
  if (iosShell(win)) await win.Capacitor?.Plugins?.SlircShell?.switchWorkspace?.({ link: origin + "/" });
  else if (macShell(win)) win.webkit?.messageHandlers?.slircSwitchWorkspace?.postMessage({ open: origin });
  else win.location?.assign(browserLink);
}

export type ShellPermission = "granted" | "denied" | "default";
export type ShellNotificationState = { permission: ShellPermission; token?: string; environment?: "sandbox" | "production"; platform?: "apns" | "fcm" };
export type ShellNotifications = { platform: "mac" | "ios" | "android"; status: () => Promise<ShellNotificationState>; request: () => Promise<ShellNotificationState> };

export function readShellState(value: unknown): ShellNotificationState {
  const raw = (value || {}) as Record<string, unknown>;
  const permission: ShellPermission = raw.permission === "granted" || raw.permission === "denied" ? raw.permission : "default";
  const platform = raw.platform === "fcm" ? "fcm" : raw.platform === "apns" ? "apns" : undefined;
  const isFcm = platform === "fcm";
  const token = typeof raw.token === "string" && (
    isFcm ? (raw.token.length >= 32 && raw.token.length <= 512 && /^[\x21-\x7e]+$/.test(raw.token)) : /^[0-9a-f]{64,200}$/i.test(raw.token)
  ) ? (isFcm ? raw.token : raw.token.toLowerCase()) : undefined;
  const environment = raw.environment === "sandbox" || raw.environment === "production" ? raw.environment : undefined;
  return { permission, ...(token ? { token } : {}), ...(environment ? { environment } : {}), ...(platform ? { platform } : {}) };
}

export function shellNotifications(win: Win = globalThis as Win): ShellNotifications | null {
  const plugin = win.Capacitor?.Plugins?.SlircShell;
  if (iosShell(win) && typeof plugin?.notificationStatus === "function" && typeof plugin.enableNotifications === "function") {
    const mobilePlatform = win.Capacitor?.getPlatform?.() === "android" || win.SlircShellInfo?.platform === "android" ? "android" : "ios";
    return { platform: mobilePlatform, status: async () => readShellState(await plugin.notificationStatus!()), request: async () => readShellState(await plugin.enableNotifications!()) };
  }
  const mac = win.webkit?.messageHandlers?.slircNotify;
  if (typeof mac?.postMessage === "function") {
    return { platform: "mac", status: async () => readShellState(await mac.postMessage({ action: "status" })), request: async () => readShellState(await mac.postMessage({ action: "request" })) };
  }
  return null;
}

export type ShellNote = { title: string; body: string; tag: string; url: string };
export function showShellNotification(data: unknown, win: Win = globalThis as Win, focusedOn: (url: string) => boolean = onScreen): boolean {
  const note = data as Partial<ShellNote> | null;
  const mac = win.webkit?.messageHandlers?.slircNotify;
  if (typeof mac?.postMessage !== "function" || !note || typeof note.title !== "string" || typeof note.body !== "string") return false;
  const url = typeof note.url === "string" && note.url.startsWith("/") && !note.url.startsWith("//") ? note.url : "/";
  if (focusedOn(url)) return false;
  void Promise.resolve(mac.postMessage({ action: "show", title: note.title, body: note.body, tag: typeof note.tag === "string" ? note.tag : "", path: url })).catch(() => {});
  return true;
}

function onScreen(url: string): boolean {
  if (typeof document === "undefined" || !document.hasFocus() || url === "/") return false;
  return location.pathname + location.hash === url;
}
