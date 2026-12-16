import { foldIdentifier, type Message } from "@client/model.ts";
import { type AuthorizedConversation } from "@client/sync.ts";
import { messageLinkLabel, routeUrl, type Screen } from "@client/navigation.ts";
import { mountUrl } from "@client/presentation.ts";
import { type ThreadGrant } from "@client/access.ts";

export function expandedThreadParent(activeThreadParent: string | undefined, activeWireTarget: string | undefined): string {
  return activeThreadParent || activeWireTarget || "";
}

export function toggleCollapsedParent(collapsed: readonly string[], parent: string): string[] {
  const folded = foldIdentifier(parent);
  return collapsed.includes(folded) ? collapsed.filter((entry) => entry !== folded) : [...collapsed, folded];
}

export function threadsUnderParent(threads: readonly ThreadGrant[], parent: string): ThreadGrant[] {
  if (!parent) return [];
  const folded = foldIdentifier(parent);
  return threads
    .filter((thread) => foldIdentifier(thread.parent) === folded)
    .sort((a, b) => b.lastActivity - a.lastActivity || a.channel.localeCompare(b.channel));
}

export interface NestedThreads { shown: ThreadGrant[]; overflow: number }

export function nestedThreads(threads: readonly ThreadGrant[], parent: string, limit = 2): NestedThreads {
  const all = threadsUnderParent(threads, parent);
  return { shown: all.slice(0, limit), overflow: Math.max(0, all.length - limit) };
}

export function threadForRoot(threads: readonly ThreadGrant[], parent: string, root: string | undefined): ThreadGrant | undefined {
  if (!parent || !root) return undefined;
  const folded = foldIdentifier(parent);
  return threads.find((thread) => foldIdentifier(thread.parent) === folded && thread.root === root);
}

export function threadRootTextDiffers(title: string | undefined, rootText: string | undefined): boolean {
  const normalize = (value: string) => value.replace(/\s+/g, " ").trim();
  return normalize(rootText ?? "") !== normalize(title ?? "");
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

export function adminDeletesOverIrc(conversation: AuthorizedConversation | undefined, threads: readonly Pick<ThreadGrant, "conversationId" | "parent">[]): boolean {
  if (!conversation || conversation.kind === "dm") return false;
  const channel = conversation.kind === "thread" ? threads.find((thread) => thread.conversationId === conversation.conversationId)?.parent : conversation.wireTarget;
  return !!channel && channel.startsWith("#") && !/^#(?:dm|g|t)-/i.test(channel);
}

export function threadOperationId(kind: "announce" | "root", channel: string): string {
  return `thread-${kind}:${channel}`;
}

export function isHiddenThreadAnnouncement(
  message: Message,
  threads: readonly ThreadGrant[],
  conversations: readonly AuthorizedConversation[],
  messages: readonly Message[],
): boolean {
  if (!message.clientId?.startsWith("thread-announce:") || message.state === "failed" || message.state === "uncertain") return false;
  const thread = threads.find((item) => threadOperationId("announce", item.channel) === message.clientId);
  if (!thread || (message.replyTo && message.replyTo !== thread.root)) return false;
  const parent = conversations.find((item) => item.kind !== "thread" && foldIdentifier(item.wireTarget) === foldIdentifier(thread.parent));
  return !!parent && message.conversationId === parent.conversationId &&
    messages.some((item) => item.conversationId === parent.conversationId && item.serverId === thread.root && item.state === "confirmed");
}
