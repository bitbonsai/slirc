// Signed-out view of #open-chat in the real app shell. The server answers only for the public room
// on the public playground (src/peek.ts); anywhere else the request is a 404 and the normal sign-in
// card stays. The payload feeds the shared transcript state (messages, reactions, poll views, link
// previews, avatar versions) so the room renders exactly as it does signed in. There is no IRC or
// WebSocket connection; any control that needs an account opens the sign-in card instead.
import { type ClientState } from "@client/client-state.ts";
import { embedMetaFromResponse, type EmbedMeta } from "@client/embed.ts";
import { conversationId, type Message } from "@client/model.ts";
import { type ReactionMap } from "@client/store.ts";
import { type PollView } from "@client/polls.ts";
import { validateMultiline, validateText } from "@client/protocol.ts";

export type PeekMessage = {
  id: string; time: string; nick: string; text: string; action?: boolean;
  replyTo?: string; poll?: { id: number; kind: "card" | "tally" };
  reactions?: { emoji: string; count: number; accounts: string[] }[];
};
export type PeekPayload = {
  channel: string; messages: PeekMessage[];
  polls?: Record<string, unknown>; embeds?: Record<string, unknown>; avatars?: Record<string, unknown>;
  group?: unknown;
};

export const PEEK_REFRESH_MS = 30_000;
// A focus or tab switch reads again only when the last answer is older than the server's cache.
const PEEK_STALE_MS = 15_000;

// The public room's own address, as /<slug> or the app's room URL /#<slug>; the server
// refuses every other channel. Read when this module loads, before the router canonicalizes it.
const PEEK_ROOM_SLUG = /^[a-z0-9][a-z0-9_-]{0,63}$/;

export function peekRoomSlug(openRoom?: string): string {
  const slug = (openRoom || "").trim().replace(/^#/, "").toLowerCase();
  return PEEK_ROOM_SLUG.test(slug) ? slug : "open-chat";
}

export function peekPath(pathname: string, hash = "", openRoom = "#open-chat"): string {
  const slug = peekRoomSlug(openRoom);
  const path = pathname.replace(/\/+$/, "") || "/";
  return path.toLowerCase() === `/${slug}` || (path === "/" && hash.toLowerCase() === `#${slug}`) ? slug : "";
}
// The bare root lands on the room too, but only on the public playground, which /auth/me tells
// (its signed-out answer carries `signup` and `openRoom`). A root with a query (a device pairing
// code, a failed magic link) or a fragment keeps the sign-in card.
export function rootPeekPath(pathname: string, hash: string, search: string, playground: boolean, openRoom = "#open-chat"): string {
  const path = pathname.replace(/\/+$/, "") || "/";
  return playground && path === "/" && (!hash || hash === "#") && (!search || search === "?") ? peekRoomSlug(openRoom) : "";
}
// Read at load too: the router drops a pairing code or an unconfigured open-room path from the
// address before /auth/me answers.
const initialLocation = typeof location === "undefined"
  ? { pathname: "", hash: "", search: "" }
  : { pathname: location.pathname, hash: location.hash, search: location.search };
const landing = peekPath(initialLocation.pathname, initialLocation.hash);

// A channel group's public page, /#<slug>-general (or legacy /g/<slug>): the group's name,
// description, repository and channels, with #<slug>-general as the read-only room. The server
// answers only for an active group.
export type PeekGroup = { slug: string; name: string; description: string; repo: string; website: string; iconUrl: string; readmeVersion: number; preview: string | null; channels: { channel: string; name: string; heading: string; link: string }[] };

export function groupPath(pathname: string, hash = ""): string {
  const fromPath = /^\/g\/([a-z0-9][a-z0-9-]{0,14}[a-z0-9])\/?$/i.exec(pathname)?.[1];
  if (fromPath) return fromPath.toLowerCase();
  const path = pathname.replace(/\/+$/, "") || "/";
  if (path !== "/") return "";
  const fromHash = /^#([a-z0-9][a-z0-9-]{0,14}[a-z0-9])-general$/i.exec(hash)?.[1];
  return fromHash ? fromHash.toLowerCase() : "";
}
// Any /#<channel> fragment or /?room=%23<channel> deep link at the root, so direct links to a
// project's channels (like /#myarc-feedback or /?room=%23myarc-feedback&msg=…) can be read
// signed out too; the server decides whether the room is peekable.
export function channelHashPath(pathname: string, hash = "", search = ""): string {
  const path = pathname.replace(/\/+$/, "") || "/";
  if (path !== "/") return "";
  const match = /^#([a-z0-9][a-z0-9_-]{1,31})$/i.exec(hash);
  if (match) return match[1].toLowerCase();
  const room = search ? new URLSearchParams(search).get("room") || "" : "";
  const queryMatch = /^#([a-z0-9][a-z0-9_-]{1,31})$/i.exec(room.trim());
  return queryMatch ? queryMatch[1].toLowerCase() : "";
}
const groupLanding = groupPath(initialLocation.pathname, initialLocation.hash);

export function cleanPeekGroup(value: unknown): PeekGroup | null {
  const item = value as Partial<PeekGroup> | null;
  if (!item || typeof item.slug !== "string" || typeof item.name !== "string" || !Array.isArray(item.channels)) return null;
  return {
    slug: item.slug, name: item.name, description: String(item.description ?? ""), repo: String(item.repo ?? ""), website: /^https:\/\//i.test(String(item.website ?? "")) ? String(item.website) : "", iconUrl: String(item.iconUrl ?? ""), readmeVersion: Number.isSafeInteger(item.readmeVersion) ? item.readmeVersion as number : 0,
    preview: typeof item.preview === "string" ? item.preview : null,
    channels: item.channels.filter((channel) => typeof channel?.channel === "string")
      .map((channel) => ({ channel: channel.channel, name: String(channel.name ?? ""), heading: String(channel.heading ?? ""), link: String(channel.link ?? "") })),
  };
}

// Join on a group page means sign in first. The slug waits here, on this browser, until the
// signed-in app picks it up; an hour later it no longer counts, so an old click never joins anything.
const JOIN_INTENT_KEY = "slirc-join-group";
const JOIN_INTENT_MS = 60 * 60_000;

export function saveJoinIntent(slug: string, now = Date.now()): void {
  try { localStorage.setItem(JOIN_INTENT_KEY, JSON.stringify({ slug, at: now })); } catch { /* without storage the person joins from the Channels page */ }
}

export function takeJoinIntent(now = Date.now()): string {
  try {
    const saved = JSON.parse(localStorage.getItem(JOIN_INTENT_KEY) || "null");
    localStorage.removeItem(JOIN_INTENT_KEY);
    return saved && typeof saved.slug === "string" && groupPath(`/g/${saved.slug}`) && now - Number(saved.at) < JOIN_INTENT_MS ? saved.slug : "";
  } catch { return ""; }
}

// Draft typed in the authless peek composer before verifying. Kept in localStorage across the
// OAuth redirect or email sign-in round trip, and expires after an hour like join intent.
const PEEK_DRAFT_KEY = "slirc-peek-draft";

export function savePeekDraft(channel: string, text: string, now = Date.now()): void {
  const clean = text.trim();
  const room = channel.trim().toLowerCase();
  if (!clean || !room) return;
  try { localStorage.setItem(PEEK_DRAFT_KEY, JSON.stringify({ channel: room, text: clean, at: now })); } catch { /* ignore storage errors */ }
}

export function peekSavedDraft(now = Date.now()): { channel: string; text: string } | null {
  try {
    const saved = JSON.parse(localStorage.getItem(PEEK_DRAFT_KEY) || "null");
    if (!saved || typeof saved.channel !== "string" || typeof saved.text !== "string") return null;
    if (now - Number(saved.at) >= JOIN_INTENT_MS) { localStorage.removeItem(PEEK_DRAFT_KEY); return null; }
    const channel = saved.channel.trim();
    const text = saved.text.trim();
    return channel && text ? { channel, text } : null;
  } catch { return null; }
}

// A pending post is only ever the text explicitly submitted; opening sign-in any other way drops it.
export function clearPeekDraft(): void {
  try { localStorage.removeItem(PEEK_DRAFT_KEY); } catch { /* ignore storage errors */ }
}

export function takePeekDraft(channel: string, now = Date.now()): string {
  const room = channel.trim().toLowerCase();
  if (!room) return "";
  try {
    const saved = JSON.parse(localStorage.getItem(PEEK_DRAFT_KEY) || "null");
    if (!saved || typeof saved.channel !== "string" || typeof saved.text !== "string") return "";
    if (now - Number(saved.at) >= JOIN_INTENT_MS) { localStorage.removeItem(PEEK_DRAFT_KEY); return ""; }
    if (saved.channel.toLowerCase() !== room) return "";
    localStorage.removeItem(PEEK_DRAFT_KEY);
    return saved.text;
  } catch { return ""; }
}

const MSGID = /^[A-Za-z0-9_-]{1,64}$/;

// One payload to the transcript's own model. Ids are stable across refreshes so rows keep their DOM.
export function peekState(body: PeekPayload) {
  const conversation = conversationId("room", body.channel);
  const messages: Message[] = [];
  const reactions: ReactionMap = {};
  const cards = new Set<number>();
  body.messages.forEach((m, index) => {
    if (!m || typeof m.nick !== "string" || typeof m.text !== "string" || typeof m.time !== "string") return;
    const serverId = typeof m.id === "string" && MSGID.test(m.id) ? m.id : undefined;
    const poll = m.poll && Number.isInteger(m.poll.id) && (m.poll.kind === "card" || m.poll.kind === "tally") ? { id: m.poll.id, kind: m.poll.kind } : undefined;
    if (poll?.kind === "card") cards.add(poll.id);
    messages.push({
      id: `peek:${serverId ?? `${m.time}:${index}`}`,
      conversationId: conversation,
      ...(serverId ? { serverId } : {}),
      ...(typeof m.replyTo === "string" && MSGID.test(m.replyTo) ? { replyTo: m.replyTo } : {}),
      authorAccount: m.nick,
      authorNick: m.nick,
      text: m.action ? `\x01ACTION ${m.text}\x01` : m.text,
      time: m.time,
      state: "confirmed",
      ...(poll ? { poll } : {}),
    });
    if (serverId && Array.isArray(m.reactions)) {
      const chips = m.reactions.filter((r) => r && typeof r.emoji === "string" && Number.isInteger(r.count) && r.count > 0)
        .map((r) => ({ emoji: r.emoji, count: r.count, mine: false, accounts: Array.isArray(r.accounts) ? r.accounts.filter((a): a is string => typeof a === "string") : [] }));
      if (chips.length) reactions[serverId] = chips;
    }
  });
  const polls: Record<number, PollView | "missing"> = {};
  for (const id of cards) {
    const view = body.polls?.[id] as PollView | undefined;
    polls[id] = view && typeof view === "object" && view.id === id && Array.isArray(view.options) ? { ...view, mine: [], canClose: false } : "missing";
  }
  const embeds: Record<string, EmbedMeta> = {};
  for (const [url, raw] of Object.entries(body.embeds ?? {})) {
    const meta = embedMetaFromResponse(raw);
    if (meta && /^https?:\/\//.test(url)) embeds[url] = meta;
  }
  const avatars: Record<string, number> = {};
  for (const [nick, version] of Object.entries(body.avatars ?? {})) if (typeof version === "number" && version > 0) avatars[nick.toLowerCase()] = version;
  return { conversation, messages, reactions, polls, embeds, avatars };
}

// A control inside the read-only shell that needs an account. Links, the media viewer and the
// shell's own chrome (sidebar toggle, sign-in bar) still work.
const elementOf = (target: EventTarget | null): Element | null => (typeof Element !== "undefined" && target instanceof Element ? target : null);

export function needsAccount(target: EventTarget | null): boolean {
  const el = elementOf(target);
  if (!el || !el.closest("#chat, header, .peek-rooms")) return false;
  if (el.closest("[data-peek-ok], .message-media, a[href]")) return false;
  return !!el.closest("button, [role='button'], [role='menuitem'], input, select, textarea, .mention");
}

export function createPeekView(deps: {
  ui: Pick<ClientState, "peekGroup" | "channelGroups" | "peekRoom" | "peekSignIn" | "peekPending" | "peekDraft" | "peekError" | "peekCancel" | "authenticated" | "booting" | "messages" | "reactions" | "embeds" | "avatarVersions" | "channel" | "direct" | "roomLabel" | "currentConversationId" | "openRooms" | "activeThread" | "sendReason">;
  polls: { prime(views: Record<number, PollView | "missing">): void };
  scrollToBottom(force?: boolean): void;
  nextTick(callback: () => void): void;
  signedInBefore(): boolean;
  // The bare root became the room: show its screen (on a phone the root is the Home tab).
  openRoom?(channel: string): void;
  fetcher?: typeof fetch;
}) {
  const { ui } = deps;
  const request = deps.fetcher ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
  let name = "";
  let loadedAt = 0;
  let inFlight: Promise<void> | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;
  let listening = false;
  let stopped = false;
  let last: PeekPayload | null = null;
  const cache = new Map<string, { at: number; body: PeekPayload }>();
  let groupLoad: Promise<PeekGroup | null> | null = null;
  let groupTaken = false;

  const active = () => !stopped && !ui.authenticated;

  function loadGroup(): Promise<PeekGroup | null> {
    return groupLoad ??= request(`/api/groups/${groupLanding}/public`, { headers: { Accept: "application/json" }, credentials: "same-origin" })
      .then(async (response) => response.ok ? cleanPeekGroup((await response.json())?.group) : null)
      .catch(() => null);
  }

  // The group page still shows the group when its room has nothing to read or the read failed.
  function showGroupWithoutMessages(): void {
    const group = ui.peekGroup;
    if (group && !ui.peekRoom) apply({ channel: group.preview ?? group.channels[0]?.channel ?? `#${group.slug}`, messages: [] });
  }

  // Signed out on /g/<slug>: read the group, then its room. An unknown group keeps the sign-in card.
  async function openGroup(): Promise<void> {
    ui.peekPending = true;
    const group = await loadGroup();
    if (!active()) return;
    if (!group) { name = ""; ui.peekPending = false; return; }
    ui.peekGroup = group;
    const target = group.preview ? group.preview.slice(1) : "";
    if (target !== name) { name = target; last = null; inFlight = null; }
    if (last) { ui.peekRoom = ""; apply(last); }
    else if (name) await refresh();
    else { showGroupWithoutMessages(); ui.peekPending = false; }
  }

  function apply(body: PeekPayload): void {
    if (!active()) return;
    const switched = !ui.peekRoom || ui.peekRoom.toLowerCase() !== body.channel.toLowerCase();
    const state = peekState(body);
    deps.polls.prime(state.polls);
    ui.embeds = { ...ui.embeds, ...state.embeds };
    ui.avatarVersions = state.avatars;
    ui.reactions = state.reactions;
    ui.channel = body.channel;
    ui.direct = false;
    ui.roomLabel = "";
    ui.activeThread = null;
    ui.openRooms = { [body.channel]: true };
    // The header reads a group channel's heading and link from here, as it does signed in.
    if (ui.peekGroup) ui.channelGroups = [{ ...ui.peekGroup, memberCount: 0 }];
    // Signed out has no composer, so its "sending unavailable" reason is not news here.
    ui.sendReason = "";
    ui.currentConversationId = state.conversation;
    ui.messages = state.messages;
    ui.peekRoom = body.channel;
    deps.nextTick(() => deps.scrollToBottom(switched));
  }

  async function read(): Promise<void> {
    const requested = name;
    if (!requested || !active()) return;
    try {
      const response = await request(`/api/peek/${requested}`, { headers: { Accept: "application/json" }, credentials: "same-origin" });
      if (name !== requested || !active()) return;
      if (!response.ok) { showGroupWithoutMessages(); return; }
      const body = await response.json() as PeekPayload;
      if (name !== requested || !active()) return;
      if (typeof body?.channel !== "string" || !Array.isArray(body.messages)) { showGroupWithoutMessages(); return; }
      const group = cleanPeekGroup(body.group);
      if (group) ui.peekGroup = group;
      loadedAt = Date.now();
      last = body;
      cache.set(requested, { at: loadedAt, body });
      apply(body);
    } catch { if (name === requested) showGroupWithoutMessages(); }
  }

  function refresh(): Promise<void> {
    return inFlight ??= read().finally(() => { inFlight = null; ui.peekPending = false; });
  }

  function selectChannel(channel: string): void {
    if (!active() || !ui.peekGroup) return;
    const target = channel.trim().toLowerCase();
    if (!target.startsWith("#") || !ui.peekGroup.channels.some((item) => item.channel.toLowerCase() === target)) return;
    if (ui.peekRoom.toLowerCase() === target) return;
    const next = target.slice(1);
    name = next;
    last = null;
    inFlight = null;
    loadedAt = 0;
    try { history.replaceState(history.state, "", `/#${next}`); } catch { /* the address is only cosmetic */ }
    const hit = cache.get(next);
    if (hit) {
      last = hit.body;
      loadedAt = hit.at;
      apply(hit.body);
      if (Date.now() - hit.at >= PEEK_STALE_MS) void refresh();
      return;
    }
    apply({ channel: target, messages: [] });
    void refresh();
  }

  function onHashChange(): void {
    if (!active() || !ui.peekGroup || typeof location === "undefined") return;
    const hash = channelHashPath(location.pathname, location.hash);
    if (hash) selectChannel(`#${hash}`);
  }

  function onVisible(): void {
    if (!document.hidden && active() && ui.peekRoom && Date.now() - loadedAt >= PEEK_STALE_MS) void refresh();
  }

  function listen(): void {
    if (listening || typeof document === "undefined") return;
    listening = true;
    timer = setInterval(() => { if (!document.hidden) void refresh(); }, PEEK_REFRESH_MS);
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onVisible);
    window.addEventListener("hashchange", onHashChange);
    // Capture runs before any row or header handler, so nothing that needs an account fires.
    document.addEventListener("click", gate, true);
    document.addEventListener("touchstart", gateTouch, { capture: true, passive: true });
    document.addEventListener("keydown", gateKey, true);
  }

  function gate(event: Event): void {
    if (!active() || !ui.peekRoom || ui.peekSignIn || !needsAccount(event.target)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    signIn();
  }
  // A long press on a row would open the message sheet; a signed-out press does nothing there.
  function gateTouch(event: Event): void {
    if (!active() || !ui.peekRoom) return;
    const el = elementOf(event.target);
    if (el?.closest("#chat .msg") && !el.closest("a[href], .message-media")) event.stopImmediatePropagation();
  }

  // Typing in the room focuses the peek composer so visitors can draft their message before verifying.
  function gateKey(event: KeyboardEvent): void {
    if (!active() || !ui.peekRoom || ui.peekSignIn || event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return;
    if (event.key.length !== 1 || event.key === " ") return;
    const el = elementOf(event.target);
    if (el?.closest("input, textarea, select, [contenteditable], dialog, .auth-modal")) return;
    const input = document.querySelector<HTMLInputElement>(".peek-input");
    if (input) { input.focus(); return; }
    event.preventDefault();
    event.stopImmediatePropagation();
    signIn();
  }

  // Only an explicit submit keeps the text as a pending post, and only text that could be sent:
  // a draft the room would refuse says so here, before anyone leaves for the sign-in round trip.
  function submitDraft(): void {
    const draft = String(ui.peekDraft ?? "").trim();
    if (!draft || !ui.peekRoom) return;
    const check = draft.includes("\n") ? validateMultiline(draft.split("\n")) : validateText(draft);
    if (!check.ok) { ui.peekError = String(check.error); return; }
    ui.peekError = "";
    savePeekDraft(ui.peekRoom, draft);
    openSignIn();
  }

  // Escape, Keep reading, an emptied composer and every other way into sign-in cancel the pending
  // post; the typed text stays in the composer, editable.
  function cancelDraft(): void {
    clearPeekDraft();
    ui.peekError = "";
  }

  ui.peekCancel = () => { cancelDraft(); ui.peekSignIn = false; };

  function signIn(): void {
    cancelDraft();
    openSignIn();
  }

  // The sign-in card opens over the room with the email field ready. From a group page, signing
  // in is how a visitor joins, so the group is remembered for the signed-in app.
  function openSignIn(): void {
    if (ui.peekGroup) saveJoinIntent(ui.peekGroup.slug);
    ui.peekSignIn = true;
    deps.nextTick(() => {
      if (typeof document === "undefined") return;
      (document.activeElement as HTMLElement | null)?.blur?.();
      document.querySelector<HTMLInputElement>(".auth-card input[type='email']")?.focus();
    });
  }

  return {
    // Called at boot: a signed-out landing on /open-chat reads the room alongside /auth/me, so the
    // shell paints as soon as both answer. A browser that was signed in before waits for /auth/me.
    start(): void {
      if (groupLanding && !deps.signedInBefore()) { void openGroup(); return; }
      if (!landing || deps.signedInBefore()) return;
      name = landing;
      ui.peekPending = true;
      void refresh();
    },
    // /auth/me said nobody is signed in; `playground` is its public-playground signup flag and
    // `openRoom` is the instance's configured public room (defaulting to #open-chat).
    signedOut(playground = false, openRoom?: string): void {
      if (groupLanding) {
        if (stopped) return;
        listen();
        void openGroup().then(() => {
          if (!active() || !ui.peekRoom) return;
          // On a phone the root is the Home tab: show the room, then put the page's own address back.
          deps.openRoom?.(ui.peekRoom);
          try { history.replaceState(history.state, "", `/#${ui.peekRoom.slice(1)}`); } catch { /* the address is only cosmetic */ }
        });
        return;
      }
      const slug = peekRoomSlug(openRoom);
      const direct = peekPath(initialLocation.pathname, initialLocation.hash, slug)
        || (typeof location === "undefined" ? "" : peekPath(location.pathname, location.hash, slug));
      const fromRoot = rootPeekPath(initialLocation.pathname, initialLocation.hash, initialLocation.search, playground, slug);
      const hashChannel = !direct && !fromRoot && playground
        ? (channelHashPath(initialLocation.pathname, initialLocation.hash, initialLocation.search)
          || (typeof location === "undefined" ? "" : channelHashPath(location.pathname, location.hash, location.search)))
        : "";
      const target = direct || fromRoot || hashChannel;
      if (!target || stopped) {
        name = "";
        ui.peekPending = false;
        return;
      }
      if (target !== name) {
        name = target;
        last = null;
        inFlight = null;
      }
      if (playground && (fromRoot || initialLocation.pathname.replace(/\/+$/, "").toLowerCase() === `/${target}`)) {
        deps.openRoom?.(`#${target}`);
      }
      listen();
      // Signing out resets the shared transcript state; an answer that landed first is drawn again.
      if (last) { ui.peekRoom = ""; apply(last); } else if (!inFlight) {
        ui.peekPending = true;
        void refresh().then(() => {
          if (!hashChannel || !active() || !ui.peekRoom) return;
          deps.openRoom?.(ui.peekRoom);
          try { history.replaceState(history.state, "", `/#${ui.peekRoom.slice(1)}`); } catch { /* the address is only cosmetic */ }
        });
      }
    },
    // Signed in: the normal app takes over the same state.
    stop(): void {
      stopped = true;
      ui.peekRoom = "";
      ui.peekGroup = null;
      ui.peekSignIn = false;
      ui.peekPending = false;
      ui.peekDraft = "";
      if (timer) clearInterval(timer);
      timer = null;
      if (listening) {
        document.removeEventListener("visibilitychange", onVisible);
        window.removeEventListener("focus", onVisible);
        window.removeEventListener("hashchange", onHashChange);
        document.removeEventListener("click", gate, true);
        document.removeEventListener("touchstart", gateTouch, true);
        document.removeEventListener("keydown", gateKey, true);
      }
      listening = false;
    },
    // Signed in: the group this browser asked to join from a group page, or the group page it
    // arrived on. Answered once, so a later reconnect never joins or routes again.
    takeGroupLanding(): { slug: string; join: boolean } | null {
      if (groupTaken) return null;
      groupTaken = true;
      const intent = takeJoinIntent();
      if (intent) return { slug: intent, join: true };
      return groupLanding ? { slug: groupLanding, join: false } : null;
    },
    refresh,
    selectChannel,
    signIn,
    submitDraft,
    cancelDraft,
    keepReading(): void { cancelDraft(); ui.peekSignIn = false; },
  };
}
