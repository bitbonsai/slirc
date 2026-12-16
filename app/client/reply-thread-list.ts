import type { ClientDatabase } from "./db.ts";
import { scopeKey } from "./model.ts";
import { badgeText } from "./store.ts";

export interface ReplyThreadRow { rootId: string; channel: string; replies: number; lastAt: string; lastBy: string; others: string[] }

export interface ReplyThreadItem {
  rootId: string;
  channel: string;
  title: string;
  label: string;
  unread: number;
  lastAt: string;
  nick?: string;
}

export const REPLY_THREADS_SHOWN = 3;

const SEED_MARKER = "reply:";

export function replyThreadMarkerId(rootId: string): string { return `reply:${rootId}`; }

export function replyThreadUnread(others: readonly string[], readAt: string | undefined): number {
  const since = Date.parse(readAt ?? "");
  if (!Number.isFinite(since)) return others.length;
  return others.filter((time) => Date.parse(time) > since).length;
}

export function replyThreadTitle(text: string | undefined, linkTitle?: (url: string) => string | undefined): string {
  const line = (text ?? "").split("\n").map((part) => part.trim()).find(Boolean) ?? "";
  let clean = line.replace(/\s+/g, " ");
  if (!clean) return "Thread";
  const url = /^<?(https?:\/\/\S+?)>?$/i.exec(clean)?.[1];
  if (url) clean = linkTitle?.(url)?.replace(/\s+/g, " ").trim() || hostOf(url) || clean;
  return clean.length > 80 ? `${clean.slice(0, 79).trimEnd()}…` : clean;
}

function hostOf(url: string): string {
  try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return ""; }
}

export function visibleReplyThreads<T>(items: readonly T[], expanded: boolean, limit = REPLY_THREADS_SHOWN): { shown: T[]; more: number } {
  if (expanded || items.length <= limit) return { shown: [...items], more: 0 };
  return { shown: items.slice(0, limit), more: items.length - limit };
}

export interface ReplyThreadConversation { conversationId: string; label: string; nick?: string }

export function createReplyThreadList(reactive: <T extends object>(value: T) => T, deps: {
  db: () => ClientDatabase | null;

  conversationFor: (channel: string) => ReplyThreadConversation | null;

  openRootId: () => string;

  show: (item: ReplyThreadItem) => void;

  linkTitle?: (url: string) => string | undefined;
  fetcher?: typeof fetch;

  storage?: Pick<Storage, "getItem" | "setItem" | "removeItem"> | null;
}) {
  const storage = () => { try { return deps.storage === undefined ? globalThis.localStorage ?? null : deps.storage; } catch { return null; } };
  const cacheKey = (db: ClientDatabase) => `slirc2-reply-threads:${scopeKey(db.scope)}`;
  const remember = (db: ClientDatabase, items: ReplyThreadItem[]) => {
    try { if (items.length) storage()?.setItem(cacheKey(db), JSON.stringify(items)); else storage()?.removeItem(cacheKey(db)); } catch { }
  };
  let epoch = 0;
  let rows: ReplyThreadRow[] = [];
  const state = reactive({
    items: [] as ReplyThreadItem[],
    listOpen: true,
    expanded: false,
    visible(): { shown: ReplyThreadItem[]; more: number } { return visibleReplyThreads(state.items, state.expanded); },
    unreadTotal(): number { return state.items.reduce((sum, item) => sum + item.unread, 0); },
    isActive(item: ReplyThreadItem): boolean { return !!deps.openRootId() && deps.openRootId() === item.rootId; },
    badge(count: number): string { return badgeText(count); },
    collapsible(): boolean { return state.expanded && state.items.length > REPLY_THREADS_SHOWN; },
    toggle(): void { state.listOpen = !state.listOpen; },
    toggleExpanded(): void { state.expanded = !state.expanded; },
    reset(): void { epoch += 1; rows = []; state.items = []; state.expanded = false; },

    restore(): void {
      const db = deps.db();
      if (!db || state.items.length) return;
      try {
        const cached = JSON.parse(storage()?.getItem(cacheKey(db)) ?? "[]");
        if (Array.isArray(cached)) state.items = cached.filter(validItem);
      } catch { }
    },

    forget(): void {
      const db = deps.db();
      if (db) try { storage()?.removeItem(cacheKey(db)); } catch { }
    },

    async load(): Promise<void> {
      const mine = ++epoch;
      const db = deps.db();
      if (!db) return;
      try {
        const response = await (deps.fetcher ?? fetch)("/api/reply-threads", { credentials: "same-origin", cache: "no-store" });
        if (!response.ok) return;
        const body = await response.json();
        if (mine !== epoch || deps.db() !== db) return;
        rows = Array.isArray(body?.threads) ? body.threads.filter(validRow) : [];
        await state.refresh();
      } catch { }
    },

    async refresh(): Promise<void> {
      const mine = epoch;
      const db = deps.db();
      if (!db) return;
      if (!await db.readMarkers.get(SEED_MARKER)) await db.advanceReadMarker(SEED_MARKER, new Date().toISOString());
      const seed = (await db.readMarkers.get(SEED_MARKER))?.time;
      const items: ReplyThreadItem[] = [];
      for (const row of rows) {
        const conversation = deps.conversationFor(row.channel);
        if (!conversation) continue;
        const [root, marker] = await Promise.all([
          db.messages.where("[conversationId+serverId]").equals([conversation.conversationId, row.rootId]).first(),
          db.readMarkers.get(replyThreadMarkerId(row.rootId)),
        ]);

        const open = deps.openRootId() === row.rootId;
        if (open) await db.advanceReadMarker(replyThreadMarkerId(row.rootId), row.lastAt);
        items.push(item(row, conversation, replyThreadTitle(root?.text, deps.linkTitle), open ? 0 : replyThreadUnread(row.others, marker?.time ?? seed)));
      }
      if (mine === epoch && deps.db() === db) { state.items = items; remember(db, items); }
    },
    async open(entry: ReplyThreadItem): Promise<void> {
      deps.show(entry);
      const db = deps.db();
      if (db && await db.advanceReadMarker(replyThreadMarkerId(entry.rootId), entry.lastAt)) await state.refresh();
    },
  });
  return state;
}

function item(row: ReplyThreadRow, conversation: ReplyThreadConversation, title: string, unread: number): ReplyThreadItem {
  return { rootId: row.rootId, channel: row.channel, title, label: conversation.label, unread, lastAt: row.lastAt, nick: conversation.nick };
}

function validItem(value: any): value is ReplyThreadItem {
  return !!value && typeof value.rootId === "string" && typeof value.channel === "string" && typeof value.title === "string"
    && typeof value.label === "string" && typeof value.unread === "number" && typeof value.lastAt === "string";
}

function validRow(value: any): value is ReplyThreadRow {
  return !!value && typeof value.rootId === "string" && typeof value.channel === "string" && typeof value.lastAt === "string"
    && Array.isArray(value.others) && value.others.every((time: unknown) => typeof time === "string");
}
