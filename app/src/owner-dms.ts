import { db } from "./db.ts";
import { type ParsedMessage } from "./irc.ts";
import { authorizedBindingById, type Binding } from "./agent-session.ts";
import { directConversations } from "./rooms.ts";
import { peekMessages } from "./peek.ts";
import { readRelayHistory } from "./relay-history.ts";
import { publish } from "./live.ts";

export const OWNER_DM_LIMIT = 100;

export type OwnerDmMessage = { messageId: string; nick: string; text: string; time: string; replyTo?: string };
export type OwnerDmReader = (channel: string, before: string, limit: number) => Promise<ParsedMessage[] | null>;

let reader: OwnerDmReader = readRelayHistory;
export function setOwnerDmReaderForTests(next: OwnerDmReader = readRelayHistory): void { reader = next; }

export function ownerDmBinding(id: string): Binding | null {
  const binding = authorizedBindingById(id);
  return binding?.status === "ready" && binding.read_owner_dms === 1 ? binding : null;
}

export function setOwnerDmAccess(bindingId: string, enabled: boolean): void {
  db.query("UPDATE agent_session_bindings SET read_owner_dms=? WHERE id=?").run(enabled ? 1 : 0, bindingId);
}

const ownerDmRows = (binding: Binding) => directConversations(binding.owner_nick)
  .filter((dm) => dm.nick.toLowerCase() !== binding.nick.toLowerCase());

export const ownerDms = (binding: Binding): { nick: string }[] => ownerDmRows(binding).map((dm) => ({ nick: dm.nick }));

export const ownerDmPeer = (binding: Binding, peer: string): string | null =>
  ownerDmRows(binding).find((dm) => dm.nick.toLowerCase() === peer.toLowerCase())?.nick ?? null;

const ownerDmChannel = (binding: Binding, peer: string): string | null =>
  ownerDmRows(binding).find((dm) => dm.nick.toLowerCase() === peer.toLowerCase())?.channel ?? null;

export function draftOwnerDm(bindingId: string, peer: string, text: string): { nick: string } | null {
  const binding = ownerDmBinding(bindingId);
  const nick = binding && ownerDmPeer(binding, peer);
  if (!binding || !nick) return null;
  publish(binding.owner_nick, "agent-draft", { agent: binding.nick, nick, text });
  return { nick };
}

export async function readOwnerDm(bindingId: string, peer: string, before: string, limit: number): Promise<OwnerDmMessage[] | null | "unavailable"> {
  const binding = ownerDmBinding(bindingId);
  const channel = binding && ownerDmChannel(binding, peer);
  if (!binding || !channel) return null;
  const size = Math.max(1, Math.min(OWNER_DM_LIMIT, Math.floor(limit) || 50));
  const items = await reader(channel, before, size);

  const still = ownerDmBinding(bindingId);
  if (!still || ownerDmChannel(still, peer) !== channel) return null;
  if (!items) return "unavailable";
  return peekMessages(items, size).map((message) => ({
    messageId: message.id, nick: message.nick, text: message.action ? `* ${message.text}` : message.text, time: message.time,
    ...(message.replyTo ? { replyTo: message.replyTo } : {}),
  }));
}
