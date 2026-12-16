import { createHash } from "node:crypto";
import { configuredOpenChannels, contactHelpers } from "./config.ts";
import { HELPER_NICKS } from "../shared/service-bots.ts";
import { db } from "./db.ts";

export const openChannels: string[] = configuredOpenChannels(process.env.OPEN_CHANNELS);

export function normalized(channel: string): string {
  return channel.trim().toLowerCase();
}

export function isOpenChannel(channel: string): boolean {
  return openChannels.includes(normalized(channel));
}

export function isMember(nick: string, channel: string): boolean {
  if (unreadyDirect(channel)) return false;
  if (isOpenChannel(channel)) return true;
  return !!db.query("SELECT 1 FROM channel_members WHERE channel = ? AND nick = ?")
    .get(normalized(channel), nick);
}

export type ChannelInfo = { channel: string; owner: string; visibility: "workspace" | "secret" | "direct"; topic: string; archived: boolean; isGroup: boolean };
export type DirectConversation = { channel: string; nick: string };

function unreadyDirect(channel: string): boolean {
  return !!db.query("SELECT 1 FROM direct_conversations WHERE channel = ? AND provision_ready IS NOT 1").get(normalized(channel));
}

export function memberChannels(nick: string): string[] {
  const rows = db.query("SELECT channel FROM channel_members WHERE nick = ?").all(nick) as { channel: string }[];
  return [...new Set([...openChannels, ...rows.map((row) => row.channel)])].filter((channel) => !unreadyDirect(channel));
}

export function agentOwnerOnlyGrant(nick: string, channel: string): boolean {
  return !!db.query("SELECT 1 FROM channel_members WHERE channel = ? AND nick = ? AND owner_only = 1").get(normalized(channel), nick);
}

export function agentCanReadChannel(nick: string, channel: string): boolean {
  const current = normalized(channel);
  if (/^#t-/i.test(current)) return false;
  const info = channelInfo(current);
  if (isOpenChannel(current) || info?.visibility === "workspace") return agentOwnerOnlyGrant(nick, current);
  return !!info && ["secret", "direct"].includes(info.visibility) && isMember(nick, current);
}

export function directConversations(nick: string): DirectConversation[] {
  return db.query(`SELECT pair.channel, pair.nick FROM (
                     SELECT channel, CASE WHEN first_nick = ? THEN second_nick ELSE first_nick END AS nick
                     FROM direct_conversations WHERE provision_ready = 1 AND (first_nick = ? OR second_nick = ?)
                   ) pair JOIN accounts self ON self.nick = ? COLLATE NOCASE
                     JOIN accounts peer ON peer.nick = pair.nick COLLATE NOCASE
                     LEFT JOIN closed_direct_conversations closed ON closed.account_id = self.account_id AND closed.channel = pair.channel
                   WHERE closed.channel IS NULL ORDER BY pair.channel`)
    .all(nick, nick, nick, nick) as DirectConversation[];
}

export function closeDirectConversation(accountId: string, nick: string, other: string): boolean {
  const [first, second] = directPair(nick, other);
  const row = db.query("SELECT channel FROM direct_conversations WHERE first_nick = ? AND second_nick = ?").get(first, second) as { channel: string } | null;
  if (!row) return false;
  db.query("INSERT INTO closed_direct_conversations (account_id, channel) VALUES (?, ?) ON CONFLICT DO NOTHING").run(accountId, row.channel);
  return true;
}

export function reopenDirectConversation(accountId: string, channel: string): void {
  db.query("DELETE FROM closed_direct_conversations WHERE account_id = ? AND channel = ?").run(accountId, normalized(channel));
}

export function reopenDirectOnMessage(channel: string): string[] {
  const row = db.query("SELECT first_nick, second_nick FROM direct_conversations WHERE channel = ? AND provision_ready = 1")
    .get(normalized(channel)) as { first_nick: string; second_nick: string } | null;
  if (!row) return [];
  db.query("DELETE FROM closed_direct_conversations WHERE channel = ?").run(normalized(channel));
  return [row.first_nick, row.second_nick];
}

export function asciiFold(value: string): string {
  return value.replace(/[A-Z]/g, (char) => String.fromCharCode(char.charCodeAt(0) + 32));
}

export function directPair(nick: string, other: string): [string, string] {
  return [asciiFold(nick), asciiFold(other)].sort() as [string, string];
}

function assertPairOnly(channel: string, first: string, second: string): void {
  const allowed = new Set([first, second]);
  const extras = (db.query("SELECT nick FROM channel_members WHERE channel = ?").all(channel) as { nick: string }[])
    .map((row) => row.nick).filter((nick) => !allowed.has(asciiFold(nick)));
  if (extras.length) throw new Error(
    `DM channel ${channel} belongs to ${first}/${second} but also has members: ${extras.join(", ")}. ` +
    `Refusing to reuse it, rename it, or delete history. Repair: remove the extra members from ${channel} ` +
    `(channel_members plus the Ergo +I list or a kick), then reopen the DM.`,
  );
}

export function directConversation(nick: string, other: string): DirectConversation | null {
  const [first, second] = directPair(nick, other);
  const row = db.query("SELECT channel FROM direct_conversations WHERE first_nick = ? AND second_nick = ?").get(first, second) as { channel: string } | null;
  if (!row) return null;
  assertPairOnly(row.channel, first, second);
  if (unreadyDirect(row.channel)) return null;
  return { channel: row.channel, nick: other };
}

export async function deleteDirectConversation(nick: string, other: string, unregister: (channel: string) => Promise<void>, clearHistory?: (channel: string) => Promise<void>): Promise<boolean> {

  const [first, second] = directPair(nick, other);
  const row = db.query("SELECT channel FROM direct_conversations WHERE first_nick = ? AND second_nick = ?").get(first, second) as { channel: string } | null;
  if (!row) return false;

  db.query("DELETE FROM direct_conversations WHERE channel = ?").run(row.channel);
  await deleteChannelTree(row.channel, unregister, clearHistory);
  return true;
}

function channelTaken(channel: string, first: string, second: string): boolean {
  const row = db.query("SELECT first_nick, second_nick FROM direct_conversations WHERE channel = ?").get(channel) as { first_nick: string; second_nick: string } | null;
  if (row) return row.first_nick !== first || row.second_nick !== second;
  const room = db.query("SELECT visibility FROM channels WHERE channel = ?").get(channel) as { visibility: string } | null;
  return !!room && room.visibility !== "direct";
}

function directChannelCandidate(first: string, second: string): string {
  const plain = `#dm-${first}-${second}`;
  if (!first.includes("-") && !second.includes("-") && plain.length <= 63 && !channelTaken(plain, first, second)) return plain;
  return `#dm-${hash(JSON.stringify([first, second])).slice(0, 56)}`;
}

export function directChannelName(nick: string, other: string): string {
  const [first, second] = directPair(nick, other);
  const existing = db.query("SELECT channel FROM direct_conversations WHERE first_nick = ? AND second_nick = ?").get(first, second) as { channel: string } | null;
  const channel = existing?.channel || directChannelCandidate(first, second);

  if (channelTaken(channel, first, second)) throw new Error(`DM channel ${channel} already exists for another room or pair; refusing access.`);
  assertPairOnly(channel, first, second);
  return channel;
}

export function createDirectConversation(nick: string, other: string, owner: string, provisioned = true): DirectConversation {
  const [first, second] = directPair(nick, other);
  const existing = db.query("SELECT channel FROM direct_conversations WHERE first_nick = ? AND second_nick = ?").get(first, second) as { channel: string } | null;
  if (existing) {
    assertPairOnly(existing.channel, first, second);
    if (provisioned) db.query("UPDATE direct_conversations SET provision_ready = 1 WHERE channel = ?").run(existing.channel);
    else db.query("UPDATE direct_conversations SET provision_ready = 0 WHERE channel = ? AND provision_ready IS NULL").run(existing.channel);
    return { channel: existing.channel, nick: other };
  }
  const channel = directChannelCandidate(first, second);

  if (db.query("SELECT 1 FROM direct_conversations WHERE channel = ?").get(channel)) {
    throw new Error(`DM channel ${channel} is already mapped to another pair; refusing to reuse it for ${first}/${second}.`);
  }
  const room = db.query("SELECT visibility FROM channels WHERE channel = ?").get(channel) as { visibility: string } | null;
  if (room && room.visibility !== "direct") throw new Error(`Channel ${channel} already exists as a ${room.visibility} room; refusing to reuse it for the ${first}/${second} DM. Repair: remove or rename that room first.`);

  if (room) assertPairOnly(channel, first, second);
  const createdAt = Date.now();
  db.transaction(() => {
    db.query("INSERT INTO direct_conversations (channel, first_nick, second_nick, provision_ready) VALUES (?, ?, ?, ?)").run(channel, first, second, provisioned ? 1 : 0);
    if (!room) db.query("INSERT INTO channels (channel, owner, visibility, topic, created_at) VALUES (?, ?, 'direct', ?, ?)")
      .run(channel, owner, `Direct message: ${first} ↔ ${second}`, createdAt);
    for (const member of [first, second]) {
      if (!db.query("SELECT 1 FROM channel_members WHERE channel = ? AND nick = ?").get(channel, member)) {
        db.query("INSERT INTO channel_members (channel, nick) VALUES (?, ?)").run(channel, member);
      }
    }
  })();
  return { channel, nick: other };
}

const ADMIN_DISCOVERY_SQL = `EXISTS (SELECT 1 FROM accounts sender
  WHERE sender.nick = ? COLLATE NOCASE AND sender.kind = 'human' AND sender.verified_at IS NOT NULL
    AND (sender.role = 'admin' OR a.role = 'admin'))`;

const OPEN_CHANNEL_EVIDENCE_SQL = openChannels.length
  ? `evidence.channel IN (${openChannels.map(() => "?").join(", ")})`
  : "0";

const NOT_OPEN_CHANNEL_SQL = (column: string) => openChannels.length
  ? `${column} NOT IN (${openChannels.map(() => "?").join(", ")})`
  : "1";

const HELPER_LIST_SQL = HELPER_NICKS.map((helper) => `'${helper}'`).join(", ");
export function sharedContacts(nick: string): string[] {
  const helpers = contactHelpers();
  const helperUnion = helpers.length ? `UNION SELECT a.nick FROM accounts a WHERE a.kind = 'bot' AND a.nick COLLATE NOCASE IN (${helpers.map(() => "?").join(", ")})` : "";
  return (db.query(`SELECT DISTINCT other.nick
                    FROM channel_members mine
                    JOIN channel_members other ON other.channel = mine.channel
                    JOIN channels channel ON channel.channel = mine.channel
                    LEFT JOIN accounts account ON account.nick = other.nick COLLATE NOCASE
                    WHERE mine.nick = ? AND other.nick <> ? AND channel.visibility <> 'direct' AND ${NOT_OPEN_CHANNEL_SQL("channel.channel")}
                      AND lower(other.nick) NOT IN (${HELPER_LIST_SQL})
                    UNION SELECT author.nick FROM public_author_evidence evidence
                    JOIN channels public_room ON public_room.channel = evidence.channel
                    JOIN accounts author ON author.account_id = evidence.account_id
                    WHERE author.nick <> ? COLLATE NOCASE AND author.kind = 'human' AND author.verified_at IS NOT NULL
                      AND public_room.visibility = 'workspace' AND public_room.archived_at IS NULL AND ${NOT_OPEN_CHANNEL_SQL("public_room.channel")}
                    UNION SELECT a.nick FROM accounts a
                    WHERE a.nick <> ? COLLATE NOCASE AND a.kind = 'human' AND a.verified_at IS NOT NULL
                      AND ${ADMIN_DISCOVERY_SQL}
                    UNION SELECT peer.nick FROM direct_conversations d
                    JOIN channels dc ON dc.channel = d.channel AND dc.visibility = 'direct' AND dc.archived_at IS NULL
                    JOIN accounts peer ON peer.nick = (CASE WHEN d.first_nick = ? THEN d.second_nick ELSE d.first_nick END) COLLATE NOCASE
                    WHERE d.provision_ready = 1 AND (d.first_nick = ? OR d.second_nick = ?)
                      AND peer.kind = 'human' AND peer.verified_at IS NOT NULL
                      AND (SELECT COUNT(*) FROM channel_members m WHERE m.channel = d.channel) = 2
                      AND (SELECT COUNT(*) FROM channel_members m WHERE m.channel = d.channel AND m.nick IN (d.first_nick, d.second_nick)) = 2
                    ${helperUnion}
                    ORDER BY nick`).all(nick, nick, ...openChannels, nick, ...openChannels, nick, nick, ...Array(3).fill(asciiFold(nick)), ...helpers) as { nick: string }[]).map((row) => row.nick);
}

const HUMAN_DISCOVERY_SQL = `(
  ${ADMIN_DISCOVERY_SQL}
  OR EXISTS (SELECT 1 FROM channel_members cm JOIN channels c ON c.channel = cm.channel
    WHERE cm.nick = a.nick COLLATE NOCASE AND c.visibility = 'workspace' AND c.archived_at IS NULL
      AND c.channel NOT LIKE '#t-%' AND c.channel NOT LIKE '#dm-%')
  OR EXISTS (SELECT 1 FROM channel_members mine
    JOIN channel_members other ON other.channel = mine.channel
    JOIN channels c ON c.channel = mine.channel
    WHERE mine.nick = ? COLLATE NOCASE AND other.nick = a.nick COLLATE NOCASE
      AND c.visibility <> 'direct' AND c.archived_at IS NULL
      AND c.channel NOT LIKE '#t-%' AND c.channel NOT LIKE '#dm-%')
  OR EXISTS (SELECT 1 FROM public_author_evidence evidence
    LEFT JOIN channels public_room ON public_room.channel = evidence.channel
    WHERE evidence.account_id = a.account_id
      AND ((public_room.visibility = 'workspace' AND public_room.archived_at IS NULL
        AND public_room.channel NOT LIKE '#t-%' AND public_room.channel NOT LIKE '#dm-%')
        OR ${OPEN_CHANNEL_EVIDENCE_SQL}))
  OR EXISTS (SELECT 1 FROM direct_conversations d
    JOIN channels dc ON dc.channel = d.channel AND dc.visibility = 'direct' AND dc.archived_at IS NULL AND d.provision_ready = 1
    WHERE ((d.first_nick = ? AND d.second_nick = LOWER(a.nick))
        OR (d.first_nick = LOWER(a.nick) AND d.second_nick = ?))
      AND EXISTS (SELECT 1 FROM channel_members m1 WHERE m1.channel = d.channel AND m1.nick = ? COLLATE NOCASE)
      AND EXISTS (SELECT 1 FROM channel_members m2 WHERE m2.channel = d.channel AND m2.nick = LOWER(a.nick) COLLATE NOCASE)
      AND (SELECT COUNT(*) FROM channel_members m3 WHERE m3.channel = d.channel) = 2)
)`;

export function humanDiscovery(senderNick: string): { sql: string; params: string[] } {
  const folded = asciiFold(senderNick);
  return { sql: HUMAN_DISCOVERY_SQL, params: [senderNick, senderNick, ...openChannels, folded, folded, folded] };
}

export function recordValidatedPublicAuthorMessage(accountId: string, channel: string, msgid: string): boolean {
  const room = channelInfo(channel);
  const isPublic = isOpenChannel(channel) || (room?.visibility === "workspace" && !room.archived);
  const author = db.query("SELECT 1 FROM accounts WHERE account_id = ? AND kind = 'human' AND verified_at IS NOT NULL").get(accountId);
  if (!author || !isPublic || !msgid) return false;
  db.query(`INSERT INTO public_author_evidence (account_id, channel, msgid, created_at)
    VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING`).run(accountId, room?.channel || normalized(channel), msgid, Date.now());
  return true;
}

export function discoverableHuman(senderNick: string, accountId: string): { id: string; nick: string } | null {
  const { sql, params } = humanDiscovery(senderNick);
  const row = db.query(`SELECT a.account_id AS id, a.nick FROM accounts a
    WHERE a.account_id = ? AND a.kind = 'human' AND a.verified_at IS NOT NULL AND ${sql}`)
    .get(accountId, ...params) as { id: string; nick: string } | null;
  return row ?? null;
}

export function channelInfo(channel: string): ChannelInfo | null {
  const row = db.query("SELECT channel, owner, visibility, topic, archived_at, is_group FROM channels WHERE channel = ?").get(normalized(channel)) as any;
  return row ? { channel: row.channel, owner: row.owner, visibility: row.visibility, topic: row.topic, archived: !!row.archived_at, isGroup: !!row.is_group } : null;
}

export function visibleChannels(nick: string): ChannelInfo[] {
  return (db.query(`SELECT c.channel, c.owner, c.visibility, c.topic, c.archived_at, c.is_group
                    FROM channels c
                    WHERE c.visibility <> 'direct' AND ((c.visibility = 'workspace' AND c.channel NOT LIKE '#t-%') OR EXISTS (
                      SELECT 1 FROM channel_members m WHERE m.channel = c.channel AND m.nick = ?
                    )) ORDER BY c.channel`).all(nick) as any[])
    .map((row) => ({ channel: row.channel, owner: row.owner, visibility: row.visibility, topic: row.topic, archived: !!row.archived_at, isGroup: !!row.is_group }));
}

export function leaveChannel(nick: string, channel: string): boolean {
  if (isOpenChannel(channel)) return false;
  const info = channelInfo(channel);
  if (!info || !isMember(nick, channel)) return false;
  db.transaction(() => {
    db.query("DELETE FROM channel_members WHERE channel = ? AND nick = ?").run(info.channel, nick);

    db.query("DELETE FROM reply_thread_people WHERE nick = ? AND root_msgid IN (SELECT root_msgid FROM reply_threads WHERE channel = ?)").run(nick.toLowerCase(), info.channel);
  })();
  return true;
}

export function joinWorkspaceChannel(nick: string, channel: string): boolean {
  const info = channelInfo(channel);
  const account = db.query("SELECT kind FROM accounts WHERE nick = ? COLLATE NOCASE").get(nick) as { kind: string } | null;

  if (account?.kind === "agent" || !info || info.visibility !== "workspace" || info.archived || /^#t-/.test(info.channel)) return false;
  db.query("INSERT INTO channel_members (channel, nick) VALUES (?, ?) ON CONFLICT DO NOTHING").run(info.channel, nick);
  return true;
}

export function watchedChannels(): string[] {
  const rows = db.query("SELECT DISTINCT channel FROM channel_members").all() as { channel: string }[];
  const channels = new Set([...openChannels, ...rows.map((row) => row.channel)]);
  if (channels.size === 0) channels.add(process.env.IRC_CHANNEL || "#untitled");
  return [...channels];
}

export function hash(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export function isValidNext(next: string | undefined): boolean {
  return typeof next === "string" && next.length <= 200
    && (/^\/[a-zA-Z0-9._/-]*$/.test(next) || /^\/#[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(next))
    && !next.startsWith("//");
}

export function defaultChannel(): string {
  return process.env.IRC_CHANNEL ? normalized(process.env.IRC_CHANNEL) : "";
}

function forgetChannelRecords(channel: string): void {
  db.query("DELETE FROM uploads WHERE channel = ? AND id NOT IN (SELECT upload_id FROM custom_emoji)").run(channel);
  db.query("DELETE FROM reminders WHERE channel = ?").run(channel);
  db.query("DELETE FROM poll_votes WHERE poll_id IN (SELECT id FROM polls WHERE channel = ?)").run(channel);
  db.query("DELETE FROM polls WHERE channel = ?").run(channel);
  db.query("DELETE FROM helper_catchups WHERE channel = ?").run(channel);
  db.query("DELETE FROM public_author_evidence WHERE channel = ?").run(channel);
  for (const table of ["reply_thread_msgs", "reply_thread_people"]) db.query(`DELETE FROM ${table} WHERE root_msgid IN (SELECT root_msgid FROM reply_threads WHERE channel = ?)`).run(channel);
  db.query("DELETE FROM reply_threads WHERE channel = ?").run(channel);

  db.query("DELETE FROM project_repos WHERE channel = ?").run(channel);

  db.query("DELETE FROM webhooks WHERE channel = ?").run(channel);

  db.query("DELETE FROM channel_group_members WHERE channel = ?").run(channel);
}

export async function deleteChannelTree(channel: string, unregister: (channel: string) => Promise<void>, clearHistory?: (channel: string) => Promise<void>): Promise<void> {
  if (clearHistory) await clearHistory(channel).catch(() => {});
  await unregister(channel);
  db.transaction(() => {
    db.query("DELETE FROM invites WHERE channel = ?").run(channel);
    db.query("DELETE FROM channel_members WHERE channel = ?").run(channel);
    db.query("DELETE FROM channels WHERE channel = ?").run(channel);
    forgetChannelRecords(channel);
  })();
}
