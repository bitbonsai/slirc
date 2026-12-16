import { foldIdentifier, type CaseMapping } from "../shared/fold.ts";
export { foldIdentifier, type CaseMapping };

export interface AccountScope {
  instance: string;
  accountId: string;
  account: string;
  caseMapping?: CaseMapping;
}

export function scopeKey(scope: AccountScope): string {
  const url = new URL(scope.instance);
  if (!/^https?:$/.test(url.protocol) || url.username || url.password || !scope.accountId.trim() || !scope.account.trim()) {
    throw new Error("Authenticated instance/account scope required");
  }
  return JSON.stringify([url.origin, scope.accountId]);
}

export function conversationId(kind: "room" | "thread" | "dm", identity: string, mapping: CaseMapping = "ascii"): string {
  if (!identity || /[\x00-\x20\x7f]/.test(identity)) throw new Error("Invalid conversation identity");

  return JSON.stringify([kind, kind === "dm" ? identity : foldIdentifier(identity, mapping)]);
}

export interface Conversation {
  id: string;
  kind: "room" | "dm" | "thread";
  title: string;
  wireTarget?: string;
  peerAccountId?: string;
  parentId?: string;
  rootServerId?: string;
  access: "unknown" | "allowed" | "revoked";
  provisioning: "pending" | "ready" | "failed";
  error?: string;
  anchor?: ScrollAnchor;
}

export interface ScrollAnchor { messageId: string; offset: number }
export type SendState = "saving" | "queued" | "sending" | "uncertain" | "confirmed" | "failed";

export interface Message {
  id: string;
  conversationId: string;
  serverId?: string;
  clientId?: string;
  replyTo?: string;
  broadcast?: boolean;
  authorAccount: string;
  authorNick: string;
  text: string;
  time: string;
  state: SendState;
  error?: string;
  deleted?: boolean;

  replaces?: string;

  at?: string;
  chain?: string[];

  editedAt?: string;

  notice?: "agent-offline";

  poll?: { id: number; kind: "card" | "tally" };

  jobs?: { day: string; logos: string[] };
}

export interface Draft {
  conversationId: string;
  revision: string;
  text: string;
  updatedAt: number;
}

export interface MediaDraftPhoto {
  name: string;
  mime: string;
  bytes: Uint8Array;
  uploadedUrl?: string;

  width?: number;
  height?: number;
}

export interface MediaDraft {
  conversationId: string;
  revision: string;
  photos?: MediaDraftPhoto[];

  name?: string;
  mime?: string;
  bytes?: Uint8Array;
  uploadedUrl?: string;
  updatedAt: number;
}

export interface Operation {
  id: string;
  messageId: string;
  conversationId: string;
  kind: "text" | "redact" | "admin-redact";
  text: string;

  editOf?: string;

  replyTo?: string;

  broadcast?: boolean;

  redactId?: string;
  reason?: string;
  state: Exclude<SendState, "saving">;
  createdAt: number;
  attemptedAt?: number;
  error?: string;
}

export interface QueueText {
  message: Message;
  operation: Operation;
  draftRevision: string;

  mediaRevision?: string;

  editOf?: string;

  replyTo?: string;

  broadcast?: boolean;
}

export function clearsDraft(draft: Draft | undefined, send: QueueText): boolean {
  return !!draft && draft.conversationId === send.message.conversationId && draft.revision === send.draftRevision;
}

export type DeliveryEvent =
  | "persisted" | "persistence-failed" | "begin-send" | "disconnected"
  | "confirmed" | "rejected" | "retry-failed" | "explicit-resend-after-recovery";

export function deliveryState(state: SendState, event: DeliveryEvent): SendState {
  if (event === "confirmed" && state !== "saving") return "confirmed";
  if (state === "saving" && event === "persisted") return "queued";
  if (state === "saving" && event === "persistence-failed") return "failed";
  if (state === "queued" && event === "begin-send") return "sending";
  if (state === "sending" && event === "disconnected") return "uncertain";
  if ((state === "sending" || state === "queued") && event === "rejected") return "failed";
  if (state === "failed" && event === "retry-failed") return "queued";

  if (state === "uncertain" && event === "explicit-resend-after-recovery") return "queued";
  throw new Error(`Invalid delivery transition: ${state} / ${event}`);
}

export interface SyncProgress {
  conversationId: string;
  serverId: string;
  time: string;
}

export interface Tombstone { conversationId: string; serverId: string }

export interface ReactionOrdering {
  time?: string;
  source: "live" | "history";
  seq: number;
  batch?: string;
  eventId?: string;
}

export interface Reaction {
  conversationId: string;
  messageServerId: string;
  account: string;
  emoji: string;
  ordering?: ReactionOrdering;

  active?: boolean;
}

export function reactionEventWins(incoming: ReactionOrdering | undefined, existing: ReactionOrdering | undefined): boolean {
  if (!existing) return true;
  const inc = incoming ?? { source: "history" as const, seq: 0 };
  if (inc.eventId && existing.eventId && inc.eventId === existing.eventId) return false;
  if (inc.time && existing.time && inc.time !== existing.time) return inc.time > existing.time;
  if (inc.time && !existing.time) return true;
  if (!inc.time && existing.time) return false;
  if (inc.source === "live" && existing.source === "live") return inc.seq > existing.seq;
  if (inc.source === "live" && existing.source === "history") return true;
  if (inc.source === "history" && existing.source === "live") return false;
  if (inc.batch && existing.batch && inc.batch === existing.batch) return inc.seq > existing.seq;
  return false;
}

export type ProtocolEvent = (
  | { type: "message"; message: Message }
  | { type: "reaction"; reaction: Reaction; remove: boolean }
  | { type: "redaction"; conversationId: string; serverId: string }
) & { position?: { serverId: string; time: string } };

export interface CompleteBatch {
  conversationId: string;
  events: ProtocolEvent[];

  complete: true;
  checkpoint?: SyncProgress;

  window?: { after?: string; before?: string; keep?: string[] };
}

export interface DurableTransactions {
  queueText(send: QueueText): Promise<void>;
  applyBatch(batch: CompleteBatch): Promise<void>;
}

export type { RoomContext } from "../shared/room-context.ts";
