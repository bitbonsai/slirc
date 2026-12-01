import { db } from "./db.ts";
import { asciiFold, isMember, memberChannels, normalized } from "./rooms.ts";
import { blockedNicks } from "./safety.ts";
import { isDailyGreeting } from "../shared/service-bots.ts";

export const GLOBAL_SEARCH_DEFAULT_LIMIT = 30;
export const GLOBAL_SEARCH_MAX_LIMIT = 50;

export type GlobalSearchKind = "images" | "links";

export interface IndexMessageInput {
  msgid: string;
  channel: string;
  author: string;
  account?: string;
  body: string;
  at?: number;
  replyRoot?: string;
  replaces?: string;
}

export interface ParsedGlobalQuery {
  inFilter: string | null;
  from: string | null;
  terms: string[];
}

export interface GlobalSearchQuery {
  q?: string;
  in?: string;
  from?: string;
  kind?: GlobalSearchKind | null;
  limit?: number;
  offset?: number;
}

export interface GlobalSearchHit {
  id: string;
  channel: string;
  channelLabel: string;
  isDirect: boolean;
  directNick: string;
  authorNick: string;
  time: string;
  text: string;
  inThread: boolean;
}

export interface GlobalSearchResult {
  hits: GlobalSearchHit[];
  total: number;
  more: boolean;
}

const IMAGE_URL = /https?:\/\/\S+\.(?:png|jpe?g|gif|webp|avif)(?:[?#]\S*)?(?=\s|$)/i;
const UPLOAD_PATH = /\/api\/uploads\/[A-Za-z0-9_-]+/;
const ANY_URL = /https?:\/\/\S+/i;

export function bodyHasKind(body: string, kind: GlobalSearchKind): boolean {
  const hasImage = UPLOAD_PATH.test(body) || IMAGE_URL.test(body);
  return kind === "images" ? hasImage : !hasImage && ANY_URL.test(body);
}

// Parse inline `in:#channel`, `in:@nick`, and `from:@nick` filters out of a raw query string.
export function parseGlobalSearchQuery(raw: string): ParsedGlobalQuery {
  const trimmed = raw.trim();
  if (!trimmed) return { inFilter: null, from: null, terms: [] };
  let inFilter: string | null = null;
  let from: string | null = null;
  const terms: string[] = [];
  for (const token of trimmed.split(/\s+/)) {
    const fromMatch = /^from:@?(.*)$/i.exec(token);
    if (fromMatch) {
      const nick = fromMatch[1]!.trim().toLowerCase();
      if (nick) from = nick;
      continue;
    }
    const inMatch = /^in:(.*)$/i.exec(token);
    if (inMatch) {
      const target = inMatch[1]!.trim().toLowerCase();
      if (target && target !== "#" && target !== "@") inFilter = target;
      continue;
    }
    terms.push(token);
  }
  return { inFilter, from, terms };
}

// Sanitize search terms into quoted FTS5 prefix tokens so raw user input is never parsed as FTS5 syntax.
export function buildFtsMatch(terms: readonly string[]): string {
  const tokens = [...new Set(terms.join(" ").toLowerCase().match(/[\p{L}\p{N}]+/gu) || [])].slice(0, 8);
  return tokens.map((token) => `"${token}"*`).join(" AND ");
}

export function indexMessage(input: IndexMessageInput): boolean {
  const msgid = input.msgid.trim();
  const channel = normalized(input.channel);
  const author = input.author.trim();
  const account = (input.account ?? "").trim();
  const body = input.body.trim();
  if (!msgid || !channel.startsWith("#") || !author || author.toLowerCase() === "slirc" || !body) return false;
  let at = Number.isFinite(input.at) && (input.at as number) > 0 ? Math.floor(input.at as number) : Date.now();
  const replyRoot = (input.replyRoot ?? "").trim();
  const replaces = (input.replaces ?? "").trim();

  return db.transaction(() => {
    if (replaces) {
      const prev = db.query("SELECT id, at FROM messages_index WHERE msgid = ? AND channel = ?").get(replaces, channel) as { id: number; at: number } | null;
      if (prev) {
        if (prev.at > 0 && prev.at < at) at = prev.at;
        db.query("DELETE FROM messages_fts WHERE rowid = ?").run(prev.id);
        db.query("DELETE FROM messages_index WHERE id = ?").run(prev.id);
      }
    }
    const existing = db.query("SELECT id FROM messages_index WHERE msgid = ?").get(msgid) as { id: number } | null;
    if (existing) return false;
    const inserted = db.query(
      "INSERT INTO messages_index (msgid, channel, author, account, body, at, reply_root) VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id",
    ).get(msgid, channel, author, account, body, at, replyRoot) as { id: number };
    db.query("INSERT INTO messages_fts (rowid, body, author) VALUES (?, ?, ?)").run(inserted.id, body, author);
    return true;
  })();
}

export function removeIndexedMessage(msgid: string, channel?: string): boolean {
  const id = msgid.trim();
  if (!id) return false;
  return db.transaction(() => {
    const row = channel
      ? db.query("SELECT id FROM messages_index WHERE msgid = ? AND channel = ?").get(id, normalized(channel)) as { id: number } | null
      : db.query("SELECT id FROM messages_index WHERE msgid = ?").get(id) as { id: number } | null;
    if (!row) return false;
    db.query("DELETE FROM messages_fts WHERE rowid = ?").run(row.id);
    db.query("DELETE FROM messages_index WHERE id = ?").run(row.id);
    return true;
  })();
}

export function renameIndexedChannel(from: string, to: string): void {
  const before = normalized(from);
  const after = normalized(to);
  if (!before || !after || before === after) return;
  db.transaction(() => {
    db.query("UPDATE messages_index SET channel = ? WHERE channel = ?").run(after, before);
    db.query("UPDATE OR REPLACE meta SET key = ? WHERE key = ?").run(`search:backfilled:${after}`, `search:backfilled:${before}`);
  })();
}

export function deleteIndexedChannel(channel: string): void {
  const target = normalized(channel);
  if (!target) return;
  db.transaction(() => {
    db.query("DELETE FROM messages_fts WHERE rowid IN (SELECT id FROM messages_index WHERE channel = ?)").run(target);
    db.query("DELETE FROM messages_index WHERE channel = ?").run(target);
    db.query("DELETE FROM meta WHERE key = ?").run(`search:backfilled:${target}`);
  })();
}

export function isChannelBackfilled(channel: string): boolean {
  return !!db.query("SELECT 1 FROM meta WHERE key = ?").get(`search:backfilled:${normalized(channel)}`);
}

export function markChannelBackfilled(channel: string): void {
  db.query("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)").run(`search:backfilled:${normalized(channel)}`, String(Date.now()));
}

function directPeersFor(nick: string): Map<string, string> {
  const folded = asciiFold(nick);
  const rows = db.query(`
    SELECT channel, CASE WHEN first_nick = ? THEN second_nick ELSE first_nick END AS peer
    FROM direct_conversations
    WHERE provision_ready = 1 AND (first_nick = ? OR second_nick = ?)
  `).all(folded, folded, folded) as { channel: string; peer: string }[];
  const map = new Map<string, string>();
  for (const row of rows) map.set(normalized(row.channel), row.peer);
  return map;
}

export function searchIndexedMessages(viewerNick: string, query: GlobalSearchQuery = {}): GlobalSearchResult {
  const parsed = parseGlobalSearchQuery(query.q || "");
  const inFilter = (query.in || parsed.inFilter || "").trim().toLowerCase() || null;
  const fromFilter = (query.from || parsed.from || "").trim().replace(/^@/, "").toLowerCase() || null;
  const kind = query.kind ?? null;
  const match = buildFtsMatch(parsed.terms);

  // If the user typed text terms that reduced to no FTS tokens (e.g. punctuation only), return empty.
  if (parsed.terms.length > 0 && !match) return { hits: [], total: 0, more: false };
  if (!match && !fromFilter && !inFilter && !kind) return { hits: [], total: 0, more: false };

  const blocked = new Set(blockedNicks(viewerNick).map((nick) => nick.toLowerCase()));
  const directs = directPeersFor(viewerNick);
  const hideGreeting = !!(db.query("SELECT hide_greeting FROM accounts WHERE nick = ? COLLATE NOCASE").get(viewerNick) as { hide_greeting: number } | null)?.hide_greeting;

  // Compute readable channels at query time: leaving a channel or losing parent access hides its hits immediately.
  const readable = memberChannels(viewerNick)
    .map((ch) => normalized(ch))
    .filter((ch) => {
      if (!isMember(viewerNick, ch)) return false;
      const peer = directs.get(ch);
      if (peer && blocked.has(peer.toLowerCase())) return false;
      return true;
    });

  if (!readable.length) return { hits: [], total: 0, more: false };

  let scoped = readable;
  if (inFilter) {
    if (inFilter.startsWith("#")) {
      scoped = readable.filter((ch) => ch === inFilter);
    } else if (inFilter.startsWith("@")) {
      const targetNick = inFilter.slice(1);
      scoped = readable.filter((ch) => directs.get(ch)?.toLowerCase() === targetNick);
    } else {
      const asChannel = `#${inFilter}`;
      const channelMatch = readable.filter((ch) => ch === asChannel);
      scoped = channelMatch.length ? channelMatch : readable.filter((ch) => directs.get(ch)?.toLowerCase() === inFilter);
    }
    if (!scoped.length) return { hits: [], total: 0, more: false };
  }

  const limit = Math.min(Math.max(1, Math.floor(query.limit ?? GLOBAL_SEARCH_DEFAULT_LIMIT)), GLOBAL_SEARCH_MAX_LIMIT);
  const offset = Math.max(0, Math.floor(query.offset ?? 0));

  const marks = scoped.map(() => "?").join(",");
  const where: string[] = [`m.channel IN (${marks})`];
  const args: (string | number)[] = [...scoped];

  let fromSql = "messages_index m";
  if (match) {
    fromSql = "messages_fts JOIN messages_index m ON m.id = messages_fts.rowid";
    where.unshift("messages_fts MATCH ?");
    args.unshift(match);
  }

  if (fromFilter) {
    where.push("(LOWER(m.author) = ? OR LOWER(m.account) = ?)");
    args.push(fromFilter, fromFilter);
  }

  if (kind) {
    where.push("(m.body LIKE '%http://%' OR m.body LIKE '%https://%' OR m.body LIKE '%/api/uploads/%')");
  }

  const sqlWhere = where.join(" AND ");
  const needsJsFilter = blocked.size > 0 || hideGreeting || !!kind;

  type Row = { id: number; msgid: string; channel: string; author: string; account: string; body: string; at: number; reply_root: string };

  let rows: Row[];
  let total: number;

  if (!needsJsFilter) {
    total = (db.query(`SELECT COUNT(*) AS total FROM ${fromSql} WHERE ${sqlWhere}`).get(...args) as { total: number }).total;
    rows = db.query(`SELECT m.id, m.msgid, m.channel, m.author, m.account, m.body, m.at, m.reply_root FROM ${fromSql} WHERE ${sqlWhere} ORDER BY m.at DESC, m.id DESC LIMIT ? OFFSET ?`)
      .all(...args, limit, offset) as Row[];
  } else {
    // Cap scan to keep per-request work bounded while accurately filtering blocked/greeting/kind rows.
    const cap = Math.min(offset + limit + 500, 2000);
    const candidates = db.query(`SELECT m.id, m.msgid, m.channel, m.author, m.account, m.body, m.at, m.reply_root FROM ${fromSql} WHERE ${sqlWhere} ORDER BY m.at DESC, m.id DESC LIMIT ?`)
      .all(...args, cap) as Row[];
    const filtered = candidates.filter((row) => {
      if (blocked.size && (blocked.has(row.author.toLowerCase()) || (row.account && blocked.has(row.account.toLowerCase())))) return false;
      if (hideGreeting && isDailyGreeting(row.account || row.author, row.body)) return false;
      if (kind && !bodyHasKind(row.body, kind)) return false;
      return true;
    });
    total = filtered.length;
    rows = filtered.slice(offset, offset + limit);
  }

  const hits: GlobalSearchHit[] = rows.map((row) => {
    const peer = directs.get(row.channel) ?? "";
    const isDirect = Boolean(peer);
    return {
      id: row.msgid,
      channel: row.channel,
      channelLabel: isDirect ? `@${peer}` : row.channel,
      isDirect,
      directNick: peer,
      authorNick: row.author,
      time: new Date(row.at).toISOString(),
      text: row.body,
      inThread: Boolean(row.reply_root),
    };
  });

  return { hits, total, more: offset + hits.length < total };
}
