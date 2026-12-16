import { slircMode } from "./config.ts";
import { operClient } from "./grants.ts";
import { pageHistoryResult } from "./history.ts";
import { type IrcClient, type ParsedMessage } from "./irc.ts";
import { isOpenChannel, normalized } from "./rooms.ts";
import { isConcat, joinParts } from "../shared/multiline.ts";
import { openRoom } from "./welcome.ts";
import { isGroupPreviewChannel } from "./channel-groups.ts";

export type PeekReaction = { emoji: string; count: number; accounts: string[] };
export type PeekMessage = {
  id: string; time: string; nick: string; text: string; action?: true;
  replyTo?: string; poll?: { id: number; kind: "card" | "tally" }; reactions?: PeekReaction[];
};

export const PEEK_LIMIT = 50;
const PEEK_TTL_MS = 15_000;
const PAGE_TIMEOUT_MS = 5_000;
const MSGID = /^[A-Za-z0-9_-]{1,64}$/;
const POLL_ID = /^\d{1,9}$/;

export function peekable(channel: string): boolean {
  const room = normalized(channel);
  if (slircMode() !== "public_playground") return false;
  return (isOpenChannel(room) && room === openRoom()) || isGroupPreviewChannel(room);
}

const nickOf = (m: ParsedMessage) => m.prefix?.split("!")[0] || "";
const msgid = (value: string | undefined) => (value && MSGID.test(value) ? value : "");

function pollOf(tags: Record<string, string>): PeekMessage["poll"] {
  if (POLL_ID.test(tags["+slirc/poll"] || "")) return { id: Number(tags["+slirc/poll"]), kind: "card" };
  if (POLL_ID.test(tags["+slirc/poll-tally"] || "")) return { id: Number(tags["+slirc/poll-tally"]), kind: "tally" };
  return undefined;
}

export function peekMessages(items: ParsedMessage[], limit = PEEK_LIMIT): PeekMessage[] {
  type Line = { tags: Record<string, string>; nick: string; text: string };
  const batches = new Map<string, { opener: ParsedMessage; first?: ParsedMessage; last?: ParsedMessage; parts: { text: string; concat: boolean }[] }>();
  const rows: Line[] = [];
  const reacts: { tags: Record<string, string>; nick: string }[] = [];
  for (const m of items) {
    if (m.command === "BATCH" && m.params[1] === "draft/multiline") {
      batches.set((m.params[0] || "").slice(1), { opener: m, parts: [] });
      continue;
    }
    const batch = m.tags.batch ? batches.get(m.tags.batch) : undefined;
    if (m.command === "PRIVMSG" && batch) {
      batch.first ??= m;
      batch.last = m;
      batch.parts.push({ text: m.params.at(-1) || "", concat: isConcat(m.tags) });
      continue;
    }
    if (m.command === "PRIVMSG") rows.push({ tags: m.tags, nick: nickOf(m), text: m.params.at(-1) || "" });
    else if (m.command === "TAGMSG") reacts.push({ tags: m.tags, nick: nickOf(m) });
  }

  for (const { opener, first, last, parts } of batches.values()) {
    if (!first || !last) continue;
    const tags = { ...first.tags, ...opener.tags };
    tags.msgid ||= opener.tags.msgid || last.tags.msgid || first.tags.msgid || "";
    tags.time ||= first.tags.time || last.tags.time || "";
    delete tags.batch;
    rows.push({ tags, nick: nickOf(first) || nickOf(opener), text: joinParts(parts) });
  }
  rows.sort((a, b) => (a.tags.time || "").localeCompare(b.tags.time || ""));

  const byId = new Map<string, PeekMessage>();
  const ordered: PeekMessage[] = [];
  for (const row of rows) {
    const nick = row.nick;
    if (!nick || /^histserv$/i.test(nick)) continue;
    let text = row.text;
    let action = false;
    if (text.startsWith("\x01")) {
      const ctcp = text.replace(/^\x01|\x01$/g, "");
      if (!/^ACTION /.test(ctcp)) continue;
      text = ctcp.slice(7);
      action = true;
    }
    if (!text.trim()) continue;
    const edited = row.tags["+draft/edit"];
    if (edited && byId.has(edited)) {
      const original = byId.get(edited)!;
      if (original.nick.toLowerCase() === nick.toLowerCase()) original.text = text;
      continue;
    }
    const id = msgid(row.tags.msgid);
    const replyTo = msgid(row.tags["+reply"] || row.tags["+draft/reply"]);
    const poll = pollOf(row.tags);
    const message: PeekMessage = {
      id, time: row.tags.time || "", nick, text,
      ...(action ? { action: true as const } : {}),
      ...(replyTo ? { replyTo } : {}),
      ...(poll ? { poll } : {}),
    };
    if (id) byId.set(id, message);
    ordered.push(message);
  }

  const tally = new Map<string, Map<string, Set<string>>>();
  reacts.sort((a, b) => (a.tags.time || "").localeCompare(b.tags.time || ""));
  for (const { tags, nick } of reacts) {
    const target = msgid(tags["+reply"] || tags["+draft/reply"]);
    const emoji = tags["+draft/react"] ?? tags["+draft/unreact"] ?? "";
    const account = tags.account || nick;
    if (!target || !byId.has(target) || !emoji || emoji.length > 64 || !account) continue;
    const forMessage = tally.get(target) ?? new Map<string, Set<string>>();
    tally.set(target, forMessage);
    const accounts = forMessage.get(emoji) ?? new Set<string>();
    forMessage.set(emoji, accounts);
    if (tags["+draft/unreact"] !== undefined) accounts.delete(account); else accounts.add(account);
  }
  for (const [target, forMessage] of tally) {
    const reactions = [...forMessage].filter(([, accounts]) => accounts.size).map(([emoji, accounts]) => ({ emoji, count: accounts.size, accounts: [...accounts] }));
    if (reactions.length) byId.get(target)!.reactions = reactions;
  }
  return ordered.slice(-limit);
}

let reader: Promise<IrcClient> | null = null;
const joined = new Set<string>();
let queue: Promise<unknown> = Promise.resolve();

function dropReader(client?: IrcClient): void {
  reader = null;
  joined.clear();
  try { client?.quit(); } catch {}
}

async function readHistory(channel: string): Promise<ParsedMessage[]> {

  reader ??= operClient(["draft/chathistory", "batch", "message-tags", "server-time", "draft/event-playback", "draft/multiline"]).then((client) => {
    client.send(`MODE ${client.nick} +B`);

    const self = client.nick.toLowerCase();
    void client.waitFor((m) => {
      const target = (m.command === "KICK" ? m.params[1] : m.command === "PART" ? (m.prefix?.split("!")[0] || "") : "")?.toLowerCase();
      if (target === self) joined.delete((m.params[0] || "").toLowerCase());
      return false;
    });
    return client;
  });
  let client: IrcClient;
  try { client = await reader; } catch (error) { reader = null; throw error; }

  if (!client.send("PING peek")) { dropReader(client); throw new Error("peek reader disconnected"); }
  if (!joined.has(channel)) {
    const self = client.nick.toLowerCase();
    const echo = client.waitFor((m) => m.command === "JOIN" && (m.params[0] || "").toLowerCase() === channel && (m.prefix?.split("!")[0] || "").toLowerCase() === self);
    if (!client.send(`JOIN ${channel}`)) { dropReader(client); throw new Error("peek reader disconnected"); }
    const ok = await Promise.race([echo.then(() => true), new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 3_000))]);
    if (!ok) { dropReader(client); throw new Error(`peek reader could not join ${channel}`); }
    joined.add(channel);
  }

  const page = await pageHistoryResult(client, channel, "*", PEEK_LIMIT * 4, PAGE_TIMEOUT_MS, true);
  if (!page.complete) { dropReader(client); throw new Error(`peek history timed out for ${channel}`); }
  return page.items;
}

export function createPeek(load: (channel: string) => Promise<ParsedMessage[]> = readHistory, now = () => Date.now()) {
  const cache = new Map<string, { at: number; messages: Promise<PeekMessage[]> }>();
  return async function peek(raw: string): Promise<PeekMessage[] | null> {
    const channel = normalized(raw);
    if (!peekable(channel)) return null;
    const hit = cache.get(channel);
    if (hit && now() - hit.at < PEEK_TTL_MS) return hit.messages;

    const messages = queue.then(() => load(channel)).then((items) => peekMessages(items));
    queue = messages.catch(() => {});
    cache.set(channel, { at: now(), messages });
    messages.catch(() => { if (cache.get(channel)?.messages === messages) cache.delete(channel); });
    return messages;
  };
}
