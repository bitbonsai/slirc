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

  channel: string;

  label: string;
  isDirect: boolean;
  directNick: string;

  blocked: boolean;
}

export interface IndexedSearchOptions {
  kind?: SearchKind | null;
  limit?: number;
  offset?: number;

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

function matchesInFilter(target: SearchTarget, filter: string): boolean {
  const needle = fold(filter);
  if (!needle) return false;
  const channel = fold(target.channel);
  if (target.isDirect) return fold(target.directNick) === needle || channel === needle;
  return channel === needle || channel.replace(/^#/, "") === needle;
}

function newestFirst(a: SearchDoc, b: SearchDoc): number {
  if (a.time !== b.time) return a.time < b.time ? 1 : -1;
  return a.serverId < b.serverId ? 1 : a.serverId > b.serverId ? -1 : 0;
}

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

    const found = new Map<string, SearchDoc>();
    for (const doc of await db.searchDocs.where("terms").anyOf(terms).toArray()) found.set(doc.id, doc);
    candidates = [...found.values()].filter((doc) => byConversation.has(doc.conversationId) && terms.every((term) => doc.terms.includes(term)));
  } else if (from || kind) {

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

export const SEARCH_INDEX_FIRST_PAGE = 200;
export const SEARCH_INDEX_WAVE = 500;
export const SEARCH_INDEX_BUDGET = 50_000;
export const SEARCH_INDEX_MONTHS = 6;

export const SEARCH_INDEX_ACTIVITY_EVENT = "slirc:user-activity";

const DAY_MS = 86_400_000;

export interface SearchIndexStatus {
  running: boolean;
  indexed: number;
  percent: number;
  capped: boolean;
}

export const SEARCH_INDEX_IDLE: SearchIndexStatus = { running: false, indexed: 0, percent: 0, capped: false };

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

  paceMs?: number;

  retryMs?: number;
}

export interface SearchIndexer {
  start(): void;
  stop(): void;

  pause(): void;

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
      if (!room) break;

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

      if (!slice.hasMore || !slice.oldest) {
        next.done = true;
        next.exhausted = true;
      } else if (reachedHorizon(next)) {
        next.done = true;
      } else if (next.oldestTime !== cursor.oldestTime) {
        stalls.delete(room.conversationId);
      } else {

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

    for (const cursor of cursors) if (!cursor.exhausted) cursor.done = false;
    const db = options.db();
    if (db) for (const cursor of cursors) void db.searchCursors.put(cursor);
    publish();
    start();
  }

  return { start, stop, pause, more, status: () => status };
}
