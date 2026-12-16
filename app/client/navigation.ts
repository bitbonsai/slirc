import { atom, type ReadableAtom } from "nanostores";
import { conversationId, type ScrollAnchor } from "./model.ts";

export type Tab = "home" | "dms" | "more";
export type Screen =
  | { kind: "tab"; tab: Tab }
  | { kind: "profile" }
  | { kind: "preferences" }
  | { kind: "settings" }
  | { kind: "channels" }
  | { kind: "invitations" }
  | { kind: "join"; token: string }
  | { kind: "admission"; token: string; destination: "help" | "founder" }
  | { kind: "irc" }
  | { kind: "agents" }
  | { kind: "admin" }
  | { kind: "room"; room: string; focusMessageId?: string; thread?: true }
  | { kind: "dm"; nick: string; focusMessageId?: string; thread?: true };

export interface ConversationDirectory {

  roomConversationId?(room: string): string | undefined;

  dmPeerAccountId?(nick: string): string | undefined;
}

export interface NavigationState {
  screen: Screen;
  conversationId: string | null;
  index: number;
  length: number;
}

export type ScrollAnchors = Record<string, ScrollAnchor>;

export interface HistoryAdapter {
  push(url: string, state: unknown): void;
  replace(url: string, state: unknown): void;
  back?(): void;
  forward?(): void;
}

export interface NavigationOptions {
  origin: string;
  history?: HistoryAdapter;
  directory?: ConversationDirectory;
  initialScrollAnchors?: ScrollAnchors;
}

export interface Navigation {
  $state: ReadableAtom<NavigationState>;
  $scrollAnchors: ReadableAtom<ScrollAnchors>;
  open(screen: Screen, options?: { replace?: boolean }): NavigationState;
  tab(tab: Tab): NavigationState;
  back(): NavigationState | undefined;
  forward(): NavigationState | undefined;
  pop(url: string | URL, state?: { nav?: number }): NavigationState;
  canGoBack(): boolean;

  setDirectory(directory: ConversationDirectory): void;

  refreshConversationId(): NavigationState;
  setScroll(anchor: ScrollAnchor): void;
  scrollFor(id?: string | null): ScrollAnchor | undefined;
  exportScrollAnchors(): ScrollAnchors;
  restoreScrollAnchors(anchors: ScrollAnchors): void;
}

const BAD_ESCAPE = /%(?![0-9a-fA-F]{2})/;
const CONTROL = /[\x00-\x1f\x7f]/;
const CHANNEL = /^#[a-z0-9][a-z0-9_-]{0,63}$/i;
const NICK = /^[a-z0-9][a-z0-9_-]{0,31}$/i;
const MESSAGE_ID = /^[a-z0-9_-]{1,512}$/i;
const JOIN_TOKEN = /^[A-Za-z0-9_-]{1,128}$/;
const ADMISSION_TOKEN = /^[A-Za-z0-9_-]{1,512}$/;

function trustedOrigin(origin: string): URL {
  let url: URL;
  try { url = new URL(origin); } catch { throw new Error("Navigation origin must be an absolute URL"); }
  if (!/^https?:$/.test(url.protocol) || url.username || url.password) throw new Error("Navigation origin must be a bare http(s) origin");
  return url;
}

const DEFAULT_PUBLIC_ROOMS = new Set(["open-chat", "help"]);

function matchesPublicRoom(slug: string, publicRooms?: Iterable<string>): boolean {
  if (!slug || slug.includes("/") || !CHANNEL.test(`#${slug}`)) return false;
  if (DEFAULT_PUBLIC_ROOMS.has(slug)) return true;
  if (!publicRooms) return false;
  for (const room of publicRooms) {
    if (room.trim().replace(/^#/, "").toLowerCase() === slug) return true;
  }
  return false;
}

export function parseRoute(raw: string, origin: string, publicRooms?: Iterable<string>): Screen | null {
  const base = trustedOrigin(origin);
  if (typeof raw !== "string" || CONTROL.test(raw) || raw.includes("\\")) return null;
  const input = raw.trim();
  if (!input || input.startsWith("//") || BAD_ESCAPE.test(input)) return null;

  let url: URL;
  try {
    url = new URL(input, base);
  } catch { return null; }
  if (!/^https?:$/.test(url.protocol) || url.origin !== base.origin || url.username || url.password) return null;

  const params = url.searchParams;
  const focus = params.get("msg");
  const roomParam = params.get("room");
  if (focus !== null && !MESSAGE_ID.test(focus)) return null;
  if (roomParam !== null && !CHANNEL.test(roomParam)) return null;
  const threadParam = params.get("thread");
  if (threadParam !== null && (threadParam !== "1" || focus === null)) return null;

  const focused = focus === null ? {} : { focusMessageId: focus, ...(threadParam ? { thread: true as const } : {}) };

  const path = url.pathname.replace(/\/+$/, "") || "/";
  const hash = url.hash.slice(1);

  if (path === "/admission") {
    if (focus !== null || roomParam !== null) return null;
    const capability = new URLSearchParams(hash);
    const token = capability.get("token") || "";
    if (token && !ADMISSION_TOKEN.test(token)) return null;
    const destination = capability.get("destination") === "founder" ? "founder" as const : "help" as const;
    return { kind: "admission", token, destination };
  }
  if (/#/.test(input) && !url.hash) return null;

  if (path === "/") {
    if (hash) {
      const room = `#${hash}`;
      if (!CHANNEL.test(room) || (roomParam !== null && roomParam !== room)) return null;
      return { kind: "room", room, ...focused };
    }
    if (roomParam !== null) {
      return { kind: "room", room: roomParam, ...focused };
    }
    if (focus !== null) return null;
    return { kind: "tab", tab: "home" };
  }
  if (path === "/dms" || path === "/more") {
    if (hash || focus !== null || roomParam !== null) return null;
    return { kind: "tab", tab: path.slice(1) as Tab };
  }

  if (path === "/prelaunch") return { kind: "invitations" };

  if (path === "/new") return hash || focus !== null || roomParam !== null ? null : { kind: "channels" };
  if (path === "/profile" || path === "/preferences" || path === "/settings" || path === "/channels" || path === "/invitations" || path === "/clients" || path === "/agents" || path === "/admin") {
    if (hash || focus !== null || roomParam !== null) return null;
    if (path === "/clients") return { kind: "irc" };
    return { kind: path.slice(1) as "profile" | "preferences" | "settings" | "channels" | "invitations" | "agents" | "admin" };
  }
  if (path.startsWith("/dm/")) {
    const nick = path.slice(4);
    if (!NICK.test(nick) || roomParam !== null || hash) return null;
    return { kind: "dm", nick, ...focused };
  }

  if (path.startsWith("/join/")) {
    const token = path.slice(6);
    if (!JOIN_TOKEN.test(token) || hash || focus !== null || roomParam !== null) return null;
    return { kind: "join", token };
  }

  const publicSlug = path.slice(1).toLowerCase();
  if (matchesPublicRoom(publicSlug, publicRooms)) {
    if (hash || roomParam !== null) return null;
    return { kind: "room", room: `#${publicSlug}`, ...focused };
  }
  return null;
}

export function routeUrl(screen: Screen): string {
  if (screen.kind === "tab") return screen.tab === "home" ? "/" : `/${screen.tab}`;
  if (screen.kind === "profile" || screen.kind === "preferences" || screen.kind === "settings" || screen.kind === "channels" || screen.kind === "invitations" || screen.kind === "agents" || screen.kind === "admin") return `/${screen.kind}`;
  if (screen.kind === "irc") return "/clients";
  if (screen.kind === "join") return `/join/${screen.token}`;
  if (screen.kind === "admission") {
    const capability = new URLSearchParams();
    if (screen.token) capability.set("token", screen.token);
    capability.set("destination", screen.destination);
    return `/admission#${capability.toString()}`;
  }
  const thread = screen.thread && screen.focusMessageId ? "&thread=1" : "";
  if (screen.kind === "dm") {
    return screen.focusMessageId ? `/dm/${screen.nick}?msg=${encodeURIComponent(screen.focusMessageId)}${thread}` : `/dm/${screen.nick}`;
  }
  return screen.focusMessageId
    ? `/?room=${encodeURIComponent(screen.room)}&msg=${encodeURIComponent(screen.focusMessageId)}${thread}`
    : `/#${screen.room.replace(/^#/, "")}`;
}

export function resolveConversationId(screen: Screen, directory: ConversationDirectory = {}): string | null {
  if (screen.kind === "tab" || screen.kind === "profile" || screen.kind === "preferences" || screen.kind === "settings" || screen.kind === "channels" || screen.kind === "invitations" || screen.kind === "join" || screen.kind === "admission" || screen.kind === "irc" || screen.kind === "agents" || screen.kind === "admin") return null;
  if (screen.kind === "room") return directory.roomConversationId?.(screen.room) ?? conversationId("room", screen.room);
  const account = directory.dmPeerAccountId?.(screen.nick);
  return account ? conversationId("dm", account) : null;
}

const noopHistory: HistoryAdapter = { push() {}, replace() {} };

export function sharedDmScreen(screen: Screen, dmPeer: (channel: string) => string | undefined): Screen | null {
  if (screen.kind !== "room" || !/^#dm-/i.test(screen.room)) return null;
  const nick = dmPeer(screen.room);
  if (!nick || !NICK.test(nick)) return null;
  return { kind: "dm", nick, ...(screen.focusMessageId ? { focusMessageId: screen.focusMessageId } : {}), ...(screen.thread ? { thread: true as const } : {}) };
}

export function messageLinkLabel(href: string, origin: string, dmPeer?: (channel: string) => string | undefined): string | null {
  const screen = parseRoute(href, origin);
  const what = screen && "thread" in screen && screen.thread ? "View thread" : "View";
  if (screen?.kind === "room" && screen.focusMessageId && /^#dm-/i.test(screen.room)) {
    const peer = dmPeer?.(screen.room);
    return peer ? `${what} in DM with ${peer}` : `${what} in DM`;
  }
  if (screen?.kind === "room" && screen.focusMessageId) return /^#t-/i.test(screen.room) ? "View in thread" : `${what} in ${screen.room}`;
  if (screen?.kind === "dm" && screen.focusMessageId) return `${what} in DM with ${screen.nick}`;
  return null;
}

export function createNavigation(options: NavigationOptions): Navigation {
  const base = trustedOrigin(options.origin);
  const history = options.history ?? noopHistory;
  let directory: ConversationDirectory = options.directory ?? {};

  interface Entry { screen: Screen; url: string; conversationId: string | null }
  const stack: Entry[] = [];
  let cursor = -1;

  const $state = atom<NavigationState>({ screen: { kind: "tab", tab: "home" }, conversationId: null, index: -1, length: 0 });
  const $scrollAnchors = atom<ScrollAnchors>({ ...(options.initialScrollAnchors ?? {}) });

  const publish = () => $state.set(cursor < 0
    ? { screen: { kind: "tab", tab: "home" }, conversationId: null, index: -1, length: stack.length }
    : { screen: stack[cursor]!.screen, conversationId: stack[cursor]!.conversationId, index: cursor, length: stack.length });

  const select = (screen: Screen, kind: "push" | "replace"): NavigationState => {
    const valid = parseRoute(routeUrl(screen), base.origin);
    if (!valid) throw new Error("Invalid navigation screen");
    const entry: Entry = { screen: valid, url: routeUrl(valid), conversationId: resolveConversationId(valid, directory) };
    if (kind === "push") {
      stack.splice(cursor + 1);
      stack.push(entry);
      cursor = stack.length - 1;
      history.push(entry.url, { nav: cursor });
    } else {
      if (cursor < 0) { stack.push(entry); cursor = 0; } else stack[cursor] = entry;
      history.replace(entry.url, { nav: cursor });
    }
    publish();
    return $state.get();
  };

  const move = (next: number): NavigationState | undefined => {
    if (next < 0 || next >= stack.length) return undefined;
    if (next < cursor) history.back?.();
    else if (next > cursor) history.forward?.();
    cursor = next;
    publish();
    return $state.get();
  };

  return {
    $state,
    $scrollAnchors,
    open: (screen, opts) => select(screen, opts?.replace ? "replace" : "push"),
    tab: (tab) => select({ kind: "tab", tab }, "push"),
    back: () => move(cursor - 1),
    forward: () => move(cursor + 1),
    pop: (raw, state) => {
      const screen = parseRoute(String(raw), base.origin);
      if (!screen) return $state.get();
      const url = routeUrl(screen);

      const position = state?.nav;
      if (Number.isInteger(position) && stack[position!]?.url === url) {
        cursor = position!;
        publish();
        return $state.get();
      }
      if (stack[cursor]?.url === url) return $state.get();
      const matches = stack.flatMap((entry, index) => entry.url === url ? [index] : []);
      if (matches.length === 1) { cursor = matches[0]!; publish(); return $state.get(); }

      return select(screen, "replace");
    },
    canGoBack: () => cursor > 0,
    setDirectory: (next) => { directory = next; },
    refreshConversationId: () => {
      if (cursor >= 0) stack[cursor]!.conversationId = resolveConversationId(stack[cursor]!.screen, directory);
      publish();
      return $state.get();
    },
    setScroll: (anchor) => {
      const id = $state.get().conversationId;
      if (!id || !MESSAGE_ID.test(anchor.messageId)) return;
      const offset = Number.isFinite(anchor.offset) ? anchor.offset : 0;
      $scrollAnchors.set({ ...$scrollAnchors.get(), [id]: { messageId: anchor.messageId, offset } });
    },
    scrollFor: (id = $state.get().conversationId) => (id ? $scrollAnchors.get()[id] : undefined),
    exportScrollAnchors: () => ({ ...$scrollAnchors.get() }),
    restoreScrollAnchors: (anchors) => $scrollAnchors.set({ ...$scrollAnchors.get(), ...anchors }),
  };
}
