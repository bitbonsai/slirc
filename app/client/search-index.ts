// The device's own search: a word index in this account's IndexedDB, filled newest-first in the
// background, and the queries that read it. Replaces the retired server-side FTS5 tables, so a
// search never leaves the browser and works for history the tab never opened.
//
// Two halves:
//   - searchIndexed(): read the docs the message pipeline already wrote.
//   - createSearchIndexer(): walk each authorized room/DM backwards with CHATHISTORY BEFORE, docs
//     only, pausing whenever the person is doing something (Ergo allows 2 commands a second).
import { searchTokens, type ClientDatabase, type SearchCursor, type SearchDoc } from "@client/db.ts";
import type { AuthorizedConversation, SyncEngine } from "@client/sync.ts";
import type { GlobalApiSearchHit, ParsedGlobalSearchQuery, SearchKind } from "@client/search.ts";

const IMAGE_URL = /https?:\/\/\S+\.(?:png|jpe?g|gif|webp|avif)(?:[?#]\S*)?(?=\s|$)/i;
const UPLOAD_PATH = /\/api\/uploads\/[A-Za-z0-9_-]+/;
const ANY_URL = /https?:\/\/\S+/i;

export const INDEXED_SEARCH_DEFAULT_LIMIT = 30;
export const INDEXED_SEARCH_MAX_LIMIT = 50;

export interface SearchTarget {
  conversationId: string;
  /** Wire target, sent to the router when a hit is opened. */
  channel: string;
  /** `#channel` or `@nick`. */
  label: string;
  isDirect: boolean;
  directNick: string;
  /** A blocked person's conversation is not searched, matching the server's old behaviour. */
  blocked: boolean;
}

export interface IndexedSearchOptions {
  kind?: SearchKind | null;
  limit?: number;
  offset?: number;
  /** Folded nicks and accounts whose messages stay hidden. */
  blocked?: readonly string[];
}

export interface IndexedSearchResult {
  rows: GlobalApiSearchHit[];
  total: number;
}

function bodyHasKind(body: string, kind: SearchKind): boolean {
  const image = UPLOAD_PATH.test(body) || IMAGE_URL.test(body);
  return kind === "images" ? image : !image && ANY_URL.test(body);
}

function fold(value: string): string {
  return value.trim().toLowerCase().replace(/^[@#]/, "");
}

// `in:#chan`, `in:@nick` or a bare word: channel first, DM peer second, like the old server filter.
function matchesInFilter(target: SearchTarget, filter: string): boolean {
  const needle = fold(filter);
  if (!needle) return false;
  const channel = fold(target.channel);
  if (target.isDirect) return fold(target.directNick) === needle || channel === needle;
  return channel === needle || channel.replace(/^#/, "") === needle;
}

// Newest first; equal times fall back to the msgid so the order is stable between queries.
function newestFirst(a: SearchDoc, b: SearchDoc): number {
  if (a.time !== b.time) return a.time < b.time ? 1 : -1;
  return a.serverId < b.serverId ? 1 : a.serverId > b.serverId ? -1 : 0;
}

/**
 * Query the local index. An empty query with no kind or author filter returns nothing, so typing in
 * the palette never dumps the whole cache.
 */
export async function searchIndexed(
  db: ClientDatabase,
  targets: readonly SearchTarget[],
  parsed: ParsedGlobalSearchQuery,
  options: IndexedSearchOptions = {},
): Promise<IndexedSearchResult> {
  const blocked = new Set((options.blocked ?? []).map(fold).filter(Boolean));
  const scoped = targets.filter((target) => !target.blocked
    && (!parsed.inFilter || matchesInFilter(target, parsed.inFilter)));
  if (!scoped.length) return { rows: [], total: 0 };

  const byConversation = new Map(scoped.map((target) => [target.conversationId, target]));
  const terms = [...new Set(parsed.terms.flatMap((term) => searchTokens(term)))];
  const from = parsed.from ? fold(parsed.from) : "";
  const kind = options.kind ?? null;
  const limit = Math.min(Math.max(1, Math.floor(options.limit ?? INDEXED_SEARCH_DEFAULT_LIMIT)), INDEXED_SEARCH_MAX_LIMIT);
  const offset = Math.max(0, Math.floor(options.offset ?? 0));

  let candidates: SearchDoc[];
  if (terms.length) {
    // The multiEntry index answers "which messages carry any of these words" — once per matching
    // word, so the same doc arrives several times — and every word must match.
    const found = new Map<string, SearchDoc>();
    for (const doc of await db.searchDocs.where("terms").anyOf(terms).toArray()) found.set(doc.id, doc);
    candidates = [...found.values()].filter((doc) => byConversation.has(doc.conversationId) && terms.every((term) => doc.terms.includes(term)));
  } else if (from || kind) {
    // No words to narrow with, so this scan is the whole readable scope. ponytail: fine for the
    // 50k-doc cap; add a per-conversation reverse cursor if a kind-only query ever feels slow.
    candidates = await db.searchDocs.where("conversationId").anyOf([...byConversation.keys()]).toArray();
  } else {
    return { rows: [], total: 0 };
  }

  const matched = candidates
    .filter((doc) => (!from || fold(doc.author) === from || fold(doc.account) === from)
      && (!blocked.size || (!blocked.has(fold(doc.author)) && !blocked.has(fold(doc.account))))
      && (!kind || bodyHasKind(doc.body, kind)))
    .sort(newestFirst);

  const rows = matched.slice(offset, offset + limit).map((doc): GlobalApiSearchHit => {
    const target = byConversation.get(doc.conversationId)!;
    return {
      id: doc.serverId,
      channel: target.channel,
      channelLabel: target.label,
      isDirect: target.isDirect,
      directNick: target.directNick,
      authorNick: doc.author,
      time: doc.time,
      text: doc.body,
      inThread: doc.inThread === 1,
    };
  });
  return { rows, total: matched.length };
}

// ---------------------------------------------------------------------------------------------
// Background backfill
// ---------------------------------------------------------------------------------------------

export const SEARCH_INDEX_FIRST_PAGE = 200;
export const SEARCH_INDEX_WAVE = 500;
export const SEARCH_INDEX_BUDGET = 50_000;
export const SEARCH_INDEX_MONTHS = 6;
/** Fired (on window) whenever the person sends, joins or opens a thread. */
export const SEARCH_INDEX_ACTIVITY_EVENT = "slirc:user-activity";

const DAY_MS = 86_400_000;

export interface SearchIndexStatus {
  running: boolean;
  indexed: number;
  percent: number;
  capped: boolean;
}

export const SEARCH_INDEX_IDLE: SearchIndexStatus = { running: false, indexed: 0, percent: 0, capped: false };

/** Backfill holds off for this long after a send, a join or an opened thread. */
export const SEARCH_INDEX_QUIET_MS = 2_000;

export function noteUserActivity(): void {
  globalThis.dispatchEvent?.(new Event(SEARCH_INDEX_ACTIVITY_EVENT));
}

export interface SearchIndexerOptions {
  db: () => ClientDatabase | null;
  sync: () => SyncEngine | null;
  conversations: () => readonly AuthorizedConversation[];
  onChange?: (status: SearchIndexStatus) => void;
  now?: () => number;
  first?: number;
  wave?: number;
  budget?: number;
  months?: number;
  quietMs?: number;
  /** Breathing room between pages: one CHATHISTORY at a time is well inside Ergo's fakelag. */
  paceMs?: number;
  /** Wait before retrying when a page could not be asked for (busy, not ready, refused). */
  retryMs?: number;
}

export interface SearchIndexer {
  start(): void;
  stop(): void;
  /** Live chat wins: hold the backfill for quietMs. */
  pause(): void;
  /** Past the cap: extend the window and the budget, then carry on walking backwards. */
  more(): void;
  status(): SearchIndexStatus;
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export function createSearchIndexer(options: SearchIndexerOptions): SearchIndexer {
  const now = options.now ?? (() => Date.now());
  const first = options.first ?? SEARCH_INDEX_FIRST_PAGE;
  const wave = options.wave ?? SEARCH_INDEX_WAVE;
  const quietMs = options.quietMs ?? SEARCH_INDEX_QUIET_MS;
  const paceMs = options.paceMs ?? 300;
  const retryMs = options.retryMs ?? 1_000;
  let budget = options.budget ?? SEARCH_INDEX_BUDGET;
  let months = options.months ?? SEARCH_INDEX_MONTHS;

  let running = false;
  let stopped = true;
  let pausedUntil = 0;
  let turn = 0;
  let scope: ClientDatabase | null = null;
  let cursors: SearchCursor[] = [];
  const stalls = new Map<string, number>();
  let status: SearchIndexStatus = { ...SEARCH_INDEX_IDLE };

  const horizonMs = (): number => months * 30 * DAY_MS;

  // Rooms and DMs only: a thread room is a slice of a conversation whose parent the person is
  // already a member of, and its own backfill would spend the budget on duplicates.
  const backfillable = (): AuthorizedConversation[] =>
    options.conversations().filter((conversation) => conversation.kind !== "thread");

  const totalIndexed = (): number => cursors.reduce((sum, cursor) => sum + cursor.indexed, 0);

  function percent(): number {
    if (status.capped) return 100;
    const rooms = backfillable();
    if (!rooms.length) return 0;
    const start = now();
    let sum = 0;
    for (const room of rooms) {
      const oldest = Date.parse(cursorFor(room.conversationId).oldestTime ?? "");
      if (!Number.isFinite(oldest)) continue;
      sum += Math.min(1, Math.max(0, (start - oldest) / horizonMs()));
    }
    return Math.round((sum / rooms.length) * 100);
  }

  function publish(next: Partial<SearchIndexStatus> = {}): void {
    const indexed = totalIndexed();
    const capped = indexed >= budget || backfillable().some(({ conversationId }) => {
      const cursor = cursorFor(conversationId);
      return cursor.done && !cursor.exhausted;
    });
    status = { ...status, indexed, capped, ...next };
    status = { ...status, percent: percent() };
    options.onChange?.(status);
  }

  function cursorFor(conversationId: string): SearchCursor {
    let cursor = cursors.find((entry) => entry.conversationId === conversationId);
    if (!cursor) {
      cursor = { conversationId, indexed: 0 };
      cursors.push(cursor);
    }
    return cursor;
  }

  function reachedHorizon(cursor: SearchCursor): boolean {
    return Date.parse(cursor.oldestTime ?? "") <= now() - horizonMs();
  }

  // Round robin, skipping conversations that are done or not caught up on this connection yet.
  function nextRoom(sync: SyncEngine, rooms: readonly AuthorizedConversation[]): AuthorizedConversation | null {
    for (let step = 0; step < rooms.length; step++) {
      const candidate = rooms[(turn + step) % rooms.length]!;
      if (cursorFor(candidate.conversationId).done) continue;
      if (!sync.isReady(candidate.conversationId)) continue;
      turn = (turn + step + 1) % rooms.length;
      return candidate;
    }
    return null;
  }

  async function loop(): Promise<void> {
    while (!stopped) {
      const db = options.db();
      const sync = options.sync();
      if (!db || !sync) { await sleep(retryMs); continue; }
      if (db !== scope) {
        scope = db;
        cursors = await db.searchCursors.toArray();
        // A saved cursor may have aged past the horizon since the last session.
        for (const cursor of cursors) if (reachedHorizon(cursor)) cursor.done = true;
        stalls.clear();
        publish({ running: true });
      }
      const wait = pausedUntil - now();
      if (wait > 0) { await sleep(Math.min(wait, 250)); continue; }
      if (!sync.isAuthenticated()) { publish({ running: true }); await sleep(retryMs * 2); continue; }

      const rooms = backfillable();
      if (totalIndexed() >= budget) break;
      const room = nextRoom(sync, rooms);
      if (!room) break; // Finished, or parked until the next onReady.

      const cursor = cursorFor(room.conversationId);
      const anchor = cursor.oldestTime ? new Date(Date.parse(cursor.oldestTime) - 1).toISOString() : undefined;
      const slice = await sync.indexHistory(room.conversationId, anchor, cursor.oldestTime ? wave : first).catch(() => null);
      if (stopped) return;
      if (!slice) { await sleep(retryMs); continue; }

      const next: SearchCursor = {
        conversationId: room.conversationId,
        oldestMsgid: slice.oldest?.msgid ?? cursor.oldestMsgid,
        oldestTime: slice.oldest?.time ?? cursor.oldestTime,
        indexed: cursor.indexed + slice.loaded,
        done: cursor.exhausted,
        exhausted: cursor.exhausted,
      };
      // A short page, or one with nothing in it, is the start of this conversation's history.
      if (!slice.hasMore || !slice.oldest) {
        next.done = true;
        next.exhausted = true;
      } else if (reachedHorizon(next)) {
        next.done = true;
      } else if (next.oldestTime !== cursor.oldestTime) {
        stalls.delete(room.conversationId);
      } else {
        // The page answered the same anchor: stop rather than ask for it forever.
        const tries = (stalls.get(room.conversationId) ?? 0) + 1;
        stalls.set(room.conversationId, tries);
        if (tries >= 3) next.done = true;
      }
      cursors = cursors.map((entry) => entry.conversationId === next.conversationId ? next : entry);
      await db.searchCursors.put(next);
      publish({ running: true });
      await sleep(paceMs);
    }
    running = false;
    publish({ running: false });
  }

  function start(): void {
    if (running) return;
    // onReady can fire for every room on reconnect. Only wake for unfinished work.
    if (scope && scope === options.db()) {
      if (totalIndexed() >= budget || backfillable().every(({ conversationId }) => cursorFor(conversationId).done)) return;
    }
    running = true;
    stopped = false;
    globalThis.addEventListener?.(SEARCH_INDEX_ACTIVITY_EVENT, pause);
    publish({ running: true });
    void loop().catch(() => { running = false; stopped = true; publish({ running: false }); });
  }

  function stop(): void {
    stopped = true;
    running = false;
    globalThis.removeEventListener?.(SEARCH_INDEX_ACTIVITY_EVENT, pause);
  }

  function pause(): void {
    pausedUntil = now() + quietMs;
  }

  function more(): void {
    budget += SEARCH_INDEX_BUDGET;
    months += SEARCH_INDEX_MONTHS;
    // Only the horizon blocked these rooms. One whose history simply ended stays finished.
    for (const cursor of cursors) if (!cursor.exhausted) cursor.done = false;
    const db = options.db();
    if (db) for (const cursor of cursors) void db.searchCursors.put(cursor);
    publish();
    start();
  }

  return { start, stop, pause, more, status: () => status };
}
