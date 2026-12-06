import { type ClientSession, type ClientState } from "@client/client-state.ts";
import { inIosApp, inMacApp, shellNotifications } from "@client/native-shell.ts";
import { messageFontLabel, type MessageFont } from "@client/message-font.ts";

type WebSession = { id: string; device: string; createdAt: number; current: boolean };

export function createSettingsPage(reactive: <T extends object>(value: T) => T, { core, session, nextTick }: {
  core: Pick<ClientState, "authenticated" | "account">;
  session: ClientSession;
  nextTick: (callback?: () => void) => Promise<void>;
}) {
  let epoch = 0;
  let invoker: HTMLElement | null = null;
  const local = reactive({
    notificationLoading: false,
    notificationBusy: false,
    notificationReady: false,
    notificationError: "",
    permission: "unsupported" as NotificationPermission | "unsupported",
    subscribed: false,
    preference: "all" as "all" | "mentions" | "none",
    // Where notifications come from here: web push, the Mac app, the iPhone app, or an app build
    // too old to offer them. apns is false for the iPhone app on a workspace without APNs set up.
    platform: "web" as "web" | "mac" | "ios" | "android" | "old-app",
    apns: true,
    fcm: true,
    sessions: [] as WebSession[],
    sessionsLoaded: false,
    sessionsBusy: false,
    sessionsError: "",
    signOutTarget: null as { ids: string[]; label: string } | null,
  });

  function owner() {
    const scope = session.scope();
    if (!scope || !core.authenticated || scope.account !== core.account || session.stopped() || session.signingOut()) return null;
    const key = session.key(), revision = epoch;
    return { accountId: scope.accountId, current: () => epoch === revision && session.key() === key
      && session.scope()?.accountId === scope.accountId && core.authenticated && core.account === scope.account
      && !session.stopped() && !session.signingOut() };
  }

  async function request(path: string, init?: RequestInit): Promise<Response> {
    const response = await fetch(path, { credentials: "same-origin", signal: AbortSignal.timeout(10_000), ...init });
    if (!response.ok) {
      const body = await response.json().catch(() => ({}));
      throw new Error(body.error || `Request failed (${response.status}).`);
    }
    return response;
  }

  function readPermission(): void {
    local.permission = typeof window !== "undefined" && "Notification" in window && "PushManager" in window && "serviceWorker" in navigator
      ? window.Notification.permission : "unsupported";
    if (local.permission === "unsupported" && (inIosApp() || inMacApp())) local.platform = "old-app";
  }

  async function sha256(text: string): Promise<string> {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
    return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  }

  async function registration(): Promise<ServiceWorkerRegistration> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        navigator.serviceWorker.ready,
        new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("Notifications need HTTPS and an active service worker. Reload and try again.")), 4000); }),
      ]);
    } finally { clearTimeout(timer); }
  }

  function notificationsOn(): boolean {
    return local.permission === "granted" && local.subscribed && local.preference !== "none";
  }

  function notificationStatus(): string {
    if (local.notificationLoading) return "Checking…";
    if (local.permission === "unsupported") return "Unavailable";
    if (local.permission === "denied") return local.platform === "web" ? "Blocked" : "Off in system settings";
    return notificationsOn() ? "On" : "Off";
  }

  // The line under the toggle when it can't turn on, in the words of the place it runs.
  function notificationHint(): string {
    if (local.notificationLoading) return "";
    if (local.permission === "denied") {
      if (local.platform === "mac") return "Notifications for Slirc are off in macOS. Turn them on in System Settings > Notifications > Slirc, then reopen your profile.";
      if (local.platform === "ios") return "Notifications for Slirc are off on this iPhone. Turn them on in Settings > Notifications > Slirc, then reopen your profile.";
      if (local.platform === "android") return "Notifications for Slirc are off on this device. Turn them on in Settings > Apps > Slirc > Notifications, then reopen your profile.";
      return "Allow notifications in your browser's site settings, then reopen your profile.";
    }
    if (local.permission !== "unsupported") return "";
    if (local.platform === "ios" && !local.apns) return "This workspace hasn't set up iPhone notifications yet.";
    if (local.platform === "android" && !local.fcm) return "This workspace hasn't set up Android notifications yet.";
    if (local.platform === "old-app") return "Update the Slirc app to turn on notifications here.";
    return "Web push isn't available here. On iPhone, open Slirc from your Home Screen.";
  }

  // The apps: permission comes from the system, and the server holds the preference and, for the
  // iPhone, this device's token.
  async function loadShellNotifications(scope: NonNullable<ReturnType<typeof owner>>, shell: NonNullable<ReturnType<typeof shellNotifications>>): Promise<void> {
    local.platform = shell.platform;
    const state = await shell.status();
    if (!scope.current()) return;
    const mobile = shell.platform === "ios" || shell.platform === "android";
    const device = mobile ? `?device=${state.token ? await sha256(state.token) : ""}` : "";
    const body = await (await request(`/push/preference${device}`)).json();
    if (!scope.current()) return;
    if (!["all", "mentions", "none"].includes(body.preference)) throw new Error("Could not read notification settings.");
    local.apns = shell.platform !== "ios" || body.apns === true;
    local.fcm = shell.platform !== "android" || body.fcm === true;
    const supported = shell.platform === "ios" ? local.apns : shell.platform === "android" ? local.fcm : true;
    local.permission = supported ? state.permission : "unsupported";
    local.preference = body.preference;
    local.subscribed = shell.platform === "mac" || (!!state.token && body.subscribed === true);
    local.notificationReady = true;
  }

  async function loadNotifications(): Promise<void> {
    const scope = owner();
    if (!scope || local.notificationLoading || local.notificationBusy) return;
    local.notificationLoading = true; local.notificationError = ""; local.notificationReady = false;
    const shell = shellNotifications();
    if (!shell) { local.platform = "web"; readPermission(); }
    try {
      if (shell) return await loadShellNotifications(scope, shell);
      const subscription = local.permission === "unsupported" ? null : await (await registration()).pushManager.getSubscription();
      if (!scope.current()) return;
      const digest = subscription ? await crypto.subtle.digest("SHA-256", new TextEncoder().encode(subscription.endpoint)) : null;
      const fingerprint = digest ? [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("") : "";
      if (!scope.current()) return;
      const body = await (await request(`/push/preference${fingerprint ? `?subscription=${fingerprint}` : ""}`)).json();
      if (!scope.current()) return;
      if (!["all", "mentions", "none"].includes(body.preference)) throw new Error("Could not read notification settings.");
      local.preference = body.preference;
      local.subscribed = !!subscription && body.subscribed === true;
      local.notificationReady = true;
    } catch (error) {
      if (scope.current()) local.notificationError = error instanceof Error ? error.message : "Could not load notifications.";
    } finally { if (scope.current()) local.notificationLoading = false; }
  }

  async function toggleNotifications(): Promise<void> {
    const scope = owner();
    if (!scope || !local.notificationReady || local.notificationBusy || local.notificationLoading) return;
    const shell = shellNotifications();
    if (!shell) readPermission();
    const enable = !notificationsOn();
    if (enable && (local.permission === "unsupported" || local.permission === "denied")) return;
    local.notificationBusy = true; local.notificationError = "";
    let created: PushSubscription | null = null;
    try {
      if (enable && shell) {
        // The system asks once; after a refusal it answers denied, and the hint points to Settings.
        const state = await shell.request();
        if (!scope.current()) return;
        local.permission = state.permission;
        if (state.permission !== "granted") {
          if (state.permission === "default") local.notificationError = "Permission wasn't granted. Try again when you're ready.";
          return;
        }
        if (shell.platform === "ios") {
          if (!state.token || !state.environment) throw new Error("This iPhone couldn't register for notifications. Try again.");
          await request("/push/native", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ accountId: scope.accountId, token: state.token, environment: state.environment }) });
        } else if (shell.platform === "android") {
          if (!state.token) throw new Error("This device couldn't register for notifications. Try again.");
          await request("/push/native", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ accountId: scope.accountId, token: state.token, platform: "fcm" }) });
        } else {
          await request("/push/preference", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ accountId: scope.accountId, preference: "all" }) });
        }
      } else if (enable) {
        // Request permission before any other await, while the click still supplies user activation.
        const permission = window.Notification.permission === "default" ? await window.Notification.requestPermission() : window.Notification.permission;
        if (!scope.current()) return;
        local.permission = permission;
        if (permission !== "granted") {
          if (permission === "default") local.notificationError = "Permission wasn't granted. Try again when you're ready.";
          return;
        }
        const worker = await registration();
        if (!scope.current()) return;
        let subscription = await worker.pushManager.getSubscription();
        if (!scope.current()) return;
        if (!subscription) {
          const { publicKey } = await (await request("/push/public-key")).json();
          if (!scope.current()) return;
          if (typeof publicKey !== "string" || !publicKey) throw new Error("Could not read notification key.");
          const raw = atob(publicKey.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(publicKey.length / 4) * 4, "="));
          subscription = await worker.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: Uint8Array.from(raw, (char) => char.charCodeAt(0)) });
          created = subscription;
        }
        if (!scope.current()) return;
        await request("/push/subscribe", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ accountId: scope.accountId, subscription: subscription.toJSON(), preference: "all" }) });
      } else {
        await request("/push/preference", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ accountId: scope.accountId, preference: "none" }) });
      }
      if (!scope.current()) return;
      local.preference = enable ? "all" : "none";
      if (enable) local.subscribed = true;
    } catch (error) {
      if (scope.current()) {
        if (created) await created.unsubscribe().catch(() => false);
        if (scope.current()) local.notificationError = error instanceof Error ? error.message : "Could not update notifications.";
      }
    } finally { if (scope.current()) local.notificationBusy = false; }
  }

  async function loadSessions(): Promise<void> {
    const scope = owner();
    if (!scope || local.sessionsBusy) return;
    local.sessionsBusy = true; local.sessionsError = "";
    try {
      const rows = await (await request("/api/sessions")).json();
      if (!scope.current()) return;
      if (!Array.isArray(rows) || rows.some((row) => !/^[a-f0-9]{64}$/.test(row?.id) || typeof row.device !== "string" || !Number.isFinite(row.createdAt) || typeof row.current !== "boolean")) throw new Error("Could not read sessions.");
      local.sessions = rows.sort((a, b) => Number(b.current) - Number(a.current) || b.createdAt - a.createdAt);
      local.sessionsLoaded = true;
    } catch (error) {
      if (scope.current()) local.sessionsError = error instanceof Error ? error.message : "Could not load sessions.";
    } finally { if (scope.current()) local.sessionsBusy = false; }
  }

  function askSignOut(id: string | null, button: HTMLElement): void {
    if (!owner() || local.sessionsBusy) return;
    const targets = local.sessions.filter((item) => !item.current && (id === null || item.id === id));
    if (!targets.length) return;
    invoker = button;
    local.signOutTarget = { ids: targets.map((item) => item.id), label: id === null ? "other browsers" : targets[0]!.device };
  }

  function closeSignOut(): void {
    local.signOutTarget = null;
    void nextTick(() => {
      if (invoker?.isConnected && invoker.getClientRects().length) invoker.focus();
      else document.getElementById("settings-sessions-title")?.focus();
      invoker = null;
    });
  }

  function dialogKeydown(event: KeyboardEvent): void {
    if (event.key !== "Tab") return;
    const dialog = event.currentTarget as HTMLDialogElement;
    const controls = [...dialog.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")].filter((button) => button.getClientRects().length);
    const first = controls[0], last = controls.at(-1);
    if (!first) { event.preventDefault(); dialog.focus(); return; }
    if (!dialog.contains(document.activeElement) || (event.shiftKey && document.activeElement === first) || (!event.shiftKey && document.activeElement === last)) {
      event.preventDefault(); (event.shiftKey ? last : first)?.focus();
    }
  }

  async function confirmSignOut(): Promise<void> {
    const scope = owner(), target = local.signOutTarget;
    if (!scope || !target || local.sessionsBusy) return;
    local.sessionsBusy = true; local.sessionsError = "";
    try {
      for (const id of target.ids) {
        if (!scope.current()) return;
        if (!local.sessions.some((item) => item.id === id && !item.current)) throw new Error("Sessions changed. Reload and try again.");
        await request(`/api/sessions/${encodeURIComponent(id)}?other=1`, { method: "DELETE" });
        if (!scope.current()) return;
        local.sessions = local.sessions.filter((item) => item.id !== id);
        target.ids = target.ids.filter((pending) => pending !== id);
      }
      if (scope.current()) closeSignOut();
    } catch (error) {
      if (scope.current()) local.sessionsError = error instanceof Error ? error.message : "Could not sign out browser.";
    } finally { if (scope.current()) local.sessionsBusy = false; }
  }

  function open(): void {
    void loadNotifications();
    void loadSessions();
  }

  function reset(): void {
    epoch += 1; invoker = null;
    local.sessions = []; local.sessionsLoaded = false; local.sessionsBusy = false; local.sessionsError = ""; local.signOutTarget = null;
    local.notificationLoading = false; local.notificationBusy = false; local.notificationReady = false; local.notificationError = "";
    local.permission = "unsupported"; local.preference = "all"; local.subscribed = false; local.platform = "web"; local.apns = true;
  }

  return Object.assign(local, { notificationsOn, notificationStatus, notificationHint, loadNotifications, toggleNotifications, loadSessions, askSignOut, closeSignOut, dialogKeydown, confirmSignOut, open, reset, destroy: reset,
    // "System (SF Pro)", "Monospace (JetBrains Mono)": the fonts this device will actually use.
    fontLabel: (kind: MessageFont) => messageFontLabel(kind),
    sessionDate: (timestamp: number) => new Date(timestamp).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }),
  });
}
