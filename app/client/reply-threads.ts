import { type Message } from "@client/model.ts";
import { messageLinkLabel, routeUrl, type Screen } from "@client/navigation.ts";
import { mountUrl } from "@client/presentation.ts";

const LEGACY_ANNOUNCEMENT_TEXT = /^↳ thread #t-[a-z0-9]{6}\b/i;

export interface ReplyThreadSummary {
  rootId: string;
  count: number;
  participants: string[];
  lastTime: string;
}

export interface ReplyIndex {
  byServerId: Map<string, Message>;
  rootByMessageId: Map<string, string>;
  repliesByRootId: Map<string, Message[]>;
  hiddenMessageIds: Set<string>;
}

export function isLegacyThreadAnnouncement(message: Message): boolean {
  if (message.clientId?.startsWith("thread-announce:")) return true;
  return LEGACY_ANNOUNCEMENT_TEXT.test(message.text);
}

let tickCache: WeakMap<readonly Message[], { key: string; index: ReplyIndex }> | null = null;
const summaryCache = new WeakMap<ReplyIndex, Map<string, ReplyThreadSummary | null>>();

function arrayKey(messages: readonly Message[]): string {
  const len = messages.length;
  if (len === 0) return "0";
  const first = messages[0]!;
  const last = messages[len - 1]!;
  return `${len}|${first.id}|${first.serverId ?? ""}|${first.deleted ? 1 : 0}|${last.id}|${last.serverId ?? ""}|${last.replyTo ?? ""}|${last.broadcast ? 1 : 0}|${last.deleted ? 1 : 0}|${last.editedAt ?? ""}`;
}

export function buildReplyIndex(messages: readonly Message[]): ReplyIndex {
  const key = arrayKey(messages);
  const cached = tickCache?.get(messages);
  if (cached && cached.key === key) return cached.index;

  const byServerId = new Map<string, Message>();
  for (const message of messages) {
    if (message.deleted) continue;
    if (message.serverId) byServerId.set(message.serverId, message);
    for (const oldId of message.chain ?? []) {
      if (oldId && !byServerId.has(oldId)) byServerId.set(oldId, message);
    }
  }

  const rootByMessageId = new Map<string, string>();
  const repliesByRootId = new Map<string, Message[]>();
  const hiddenMessageIds = new Set<string>();

  for (const message of messages) {
    if (message.deleted || !message.replyTo || isLegacyThreadAnnouncement(message)) continue;

    let targetId: string | undefined = message.replyTo;
    let rootMessage: Message | undefined;
    const seen = new Set<string>();
    for (let depth = 0; depth < 16 && targetId; depth += 1) {
      if (seen.has(targetId)) break;
      seen.add(targetId);
      const candidate = byServerId.get(targetId);
      if (!candidate) break;
      rootMessage = candidate;
      if (!candidate.replyTo || isLegacyThreadAnnouncement(candidate)) break;
      targetId = candidate.replyTo;
    }

    if (!rootMessage?.serverId) continue;

    if (rootMessage.id === message.id) continue;

    const rootId = rootMessage.serverId;
    rootByMessageId.set(message.id, rootId);
    const list = repliesByRootId.get(rootId);
    if (list) list.push(message);
    else repliesByRootId.set(rootId, [message]);

    if (!message.broadcast) hiddenMessageIds.add(message.id);
  }

  const index: ReplyIndex = { byServerId, rootByMessageId, repliesByRootId, hiddenMessageIds };
  if (!tickCache) {
    tickCache = new WeakMap();
    queueMicrotask(() => { tickCache = null; });
  }
  tickCache.set(messages, { key, index });
  return index;
}

export function replyThreadSummary(index: ReplyIndex, rootMessage: Message): ReplyThreadSummary | null {
  const rootId = rootMessage.serverId;
  if (!rootId) return null;
  let perIndex = summaryCache.get(index);
  if (perIndex?.has(rootId)) return perIndex.get(rootId)!;
  const replies = index.repliesByRootId.get(rootId);
  if (!replies || replies.length === 0) {
    if (!perIndex) { perIndex = new Map(); summaryCache.set(index, perIndex); }
    perIndex.set(rootId, null);
    return null;
  }
  const participants: string[] = [];
  const seen = new Set<string>();
  for (const reply of replies) {
    const key = (reply.authorNick || reply.authorAccount || "").toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    participants.push(reply.authorNick || reply.authorAccount);
    if (participants.length >= 4) break;
  }
  const summary: ReplyThreadSummary = {
    rootId,
    count: replies.length,
    participants,
    lastTime: replies[replies.length - 1]!.time,
  };
  if (!perIndex) { perIndex = new Map(); summaryCache.set(index, perIndex); }
  perIndex.set(rootId, summary);
  return summary;
}

export function replyThreadReplies(index: ReplyIndex, rootId: string): Message[] {
  if (!rootId) return [];
  const root = index.byServerId.get(rootId);
  const key = root?.serverId ?? rootId;
  return index.repliesByRootId.get(key) ?? [];
}

export function replyThreadRoot(index: ReplyIndex, rootId: string): Message | null {
  if (!rootId) return null;
  return index.byServerId.get(rootId) ?? null;
}

export function broadcastParent(index: ReplyIndex, message: Message): Message | null {
  if (!message.broadcast) return null;
  const rootId = index.rootByMessageId.get(message.id);
  if (!rootId) return null;
  return index.byServerId.get(rootId) ?? null;
}

export function threadSourceUrl(kind: "room" | "dm", parentWire: string, nick: string, messageServerId: string, replyThread = false): string {
  const thread = replyThread ? { thread: true as const } : {};
  const screen: Screen = kind === "dm" && !/^#dm-/i.test(parentWire)
    ? { kind: "dm", nick, focusMessageId: messageServerId, ...thread }
    : { kind: "room", room: parentWire, focusMessageId: messageServerId, ...thread };
  return mountUrl(routeUrl(screen));
}

const PATH_ANNOUNCEMENT = /^(↳ thread #t-\S+ — )(\/\S*)$/;
export function threadAnnouncementDisplayText(text: string, origin: string): string {
  const match = PATH_ANNOUNCEMENT.exec(text);
  if (!match || !messageLinkLabel(match[2]!, origin)) return text;
  return match[1]! + new URL(match[2]!, origin).href;
}
