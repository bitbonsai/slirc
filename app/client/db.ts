import Dexie, { type Table } from "dexie";
import {
  clearsDraft,
  foldIdentifier,
  reactionEventWins,
  scopeKey,
  type AccountScope,
  type CompleteBatch,
  type Conversation,
  type Draft,
  type DurableTransactions,
  type MediaDraft,
  type Message,
  type Operation,
  type ProtocolEvent,
  type QueueText,
  type Reaction,
  type SyncProgress,
  type Tombstone,
} from "./model.ts";

export interface ReadMarker {
  conversationId: string;
  time: string;
}

export type ReactionKey = [string, string, string, string];
export type TombstoneKey = [string, string];

export interface SearchDoc {
  id: string;
  conversationId: string;
  serverId: string;
  author: string;
  account: string;
  time: string;
  body: string;
  inThread: 0 | 1;
  terms: string[];
}

export interface SearchCursor {
  conversationId: string;
  oldestMsgid?: string;
  oldestTime?: string;
  indexed: number;

  done?: boolean;

  exhausted?: boolean;
}

const SEARCH_TERM_LIMIT = 48;

export function searchTokens(text: string): string[] {
  const found = new Set<string>();
  for (const word of text.toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) ?? []) {
    found.add(word);
    if (found.size >= SEARCH_TERM_LIMIT) break;
  }
  return [...found];
}

export function searchDocId(conversationId: string, serverId: string): string {
  return JSON.stringify([conversationId, serverId]);
}

const SEND_STATES = new Set(["saving", "queued", "sending", "uncertain", "confirmed", "failed"]);

function required(value: unknown, field: string): string {
  if (typeof value !== "string" || !value.trim()) throw new Error(`${field} required`);
  return value;
}

function assertBatch(batch: CompleteBatch): void {
  if (!batch || typeof batch !== "object") throw new Error("CompleteBatch required");
  if (batch.complete !== true) throw new Error("Incomplete batch rejected");
  required(batch.conversationId, "batch.conversationId");
  if (!Array.isArray(batch.events)) throw new Error("batch.events required");
  if (batch.events.length === 0) {
    if (batch.checkpoint) throw new Error("An empty batch cannot advance progress");
    return;
  }
  for (const event of batch.events) {
    if (!event || typeof event !== "object") throw new Error("Invalid protocol event");
    if (event.type === "message") {
      required(event.message?.id, "message.id");
      if (event.message.conversationId !== batch.conversationId) {
        throw new Error("Batch event belongs to another conversation");
      }
      required(event.message.authorAccount, "message.authorAccount");
      required(event.message.time, "message.time");
      if (typeof event.message.text !== "string") throw new Error("message.text must be a string");
      if (event.message.replyTo !== undefined && !/^[a-z0-9_-]{1,512}$/i.test(event.message.replyTo)) throw new Error("Invalid message reply target");
      if (!SEND_STATES.has(event.message.state)) throw new Error(`Invalid message state: ${event.message.state}`);
    } else if (event.type === "reaction") {
      if (event.reaction?.conversationId !== batch.conversationId) {
        throw new Error("Batch event belongs to another conversation");
      }
      required(event.reaction.messageServerId, "reaction.messageServerId");
      required(event.reaction.account, "reaction.account");
      required(event.reaction.emoji, "reaction.emoji");
    } else if (event.type === "redaction") {
      if (event.conversationId !== batch.conversationId) {
        throw new Error("Batch event belongs to another conversation");
      }
      required(event.serverId, "redaction.serverId");
    } else {
      throw new Error("Unknown protocol event");
    }
  }
  if (batch.checkpoint) {
    if (batch.checkpoint.conversationId !== batch.conversationId) {
      throw new Error("Checkpoint belongs to another conversation");
    }
    required(batch.checkpoint.serverId, "checkpoint.serverId");
    required(batch.checkpoint.time, "checkpoint.time");
    if (!Number.isFinite(Date.parse(batch.checkpoint.time)) || !batch.events.some((event) => {
      const position = event.position ?? (event.type === "message" ? event.message : undefined);
      return position?.serverId === batch.checkpoint!.serverId && position?.time === batch.checkpoint!.time;
    })) throw new Error("Checkpoint must identify an applied server event");
  }
}

export class ClientDatabase extends Dexie implements DurableTransactions {
  readonly scope: AccountScope;
  readonly conversations!: Table<Conversation, string>;
  readonly messages!: Table<Message, string>;
  readonly operations!: Table<Operation, string>;
  readonly drafts!: Table<Draft, string>;
  readonly mediaDrafts!: Table<MediaDraft, string>;
  readonly progress!: Table<SyncProgress, string>;
  readonly reactions!: Table<Reaction, ReactionKey>;
  readonly tombstones!: Table<Tombstone, TombstoneKey>;
  readonly readMarkers!: Table<ReadMarker, string>;
  readonly searchDocs!: Table<SearchDoc, string>;
  readonly searchCursors!: Table<SearchCursor, string>;

  constructor(scope: AccountScope) {
    const key = scopeKey(scope);
    super(`slirc2-${key}`);
    this.scope = scope;
    this.version(1).stores({
      conversations: "id, parentId",

      messages: "id, conversationId, [conversationId+time], &[conversationId+serverId], [conversationId+clientId]",
      operations: "id, messageId, conversationId",
      drafts: "conversationId",
      progress: "conversationId",
      reactions: "[conversationId+messageServerId+account+emoji]",
      tombstones: "[conversationId+serverId]",
    });

    this.version(2).stores({ mediaDrafts: "conversationId" });

    this.version(3).stores({ readMarkers: "conversationId" });

    this.version(4).stores({ searchDocs: "id, *terms, conversationId, [conversationId+time]", searchCursors: "conversationId" });
  }

  async advanceReadMarker(conversationId: string, time: string): Promise<boolean> {
    required(conversationId, "conversationId");
    if (!Number.isFinite(Date.parse(time))) throw new Error("Read marker time must be a timestamp");
    return this.transaction("rw", this.readMarkers, async () => {
      const previous = await this.readMarkers.get(conversationId);
      if (previous && Date.parse(previous.time) >= Date.parse(time)) return false;
      await this.readMarkers.put({ conversationId, time });
      return true;
    });
  }

  private sameAccount(a: string, b: string): boolean {
    return foldIdentifier(a, this.scope.caseMapping) === foldIdentifier(b, this.scope.caseMapping);
  }

  private assertQueueText(send: QueueText): void {
    if (!send || typeof send !== "object") throw new Error("QueueText required");
    const { message, operation } = send;
    required(message?.id, "message.id");
    required(message?.conversationId, "message.conversationId");
    required(message?.authorAccount, "message.authorAccount");
    required(message?.time, "message.time");
    if (typeof message.text !== "string") throw new Error("message.text must be a string");
    if (!SEND_STATES.has(message.state)) throw new Error(`Invalid message state: ${message.state}`);

    if (!this.sameAccount(message.authorAccount, this.scope.account)) {
      throw new Error("Queued message author must be the authenticated account");
    }
    required(send.draftRevision, "draftRevision");
    required(operation?.id, "operation.id");
    required(operation?.messageId, "operation.messageId");
    if (operation.messageId !== message.id) throw new Error("Operation must target its message");
    if (operation.conversationId !== message.conversationId) {
      throw new Error("Operation and message must share a conversation");
    }
    if (operation.kind !== "text") throw new Error("Only text operations are durable here");
    if (operation.text !== message.text) throw new Error("Operation and message text must agree");

    if (operation.state !== "queued") throw new Error("queueText requires a queued operation");
    if (message.state !== "saving" && message.state !== "queued") {
      throw new Error("A queued send starts from saving or queued");
    }
    if (message.clientId !== undefined && message.clientId !== operation.id) {
      throw new Error("message.clientId must be the correlation id of its operation");
    }
    if (send.mediaRevision !== undefined && (typeof send.mediaRevision !== "string" || !send.mediaRevision.trim())) {
      throw new Error("mediaRevision must be a non-empty string");
    }
    if (send.editOf !== undefined && (typeof send.editOf !== "string" || !send.editOf.trim() || /[\u0000-\u0020\u007f]/.test(send.editOf))) {
      throw new Error("editOf must be a non-empty server msgid");
    }
    if (operation.editOf !== undefined && operation.editOf !== send.editOf) {
      throw new Error("operation.editOf must match the queued edit target");
    }
    if (send.replyTo !== undefined && !/^[a-z0-9_-]{1,512}$/i.test(send.replyTo)) throw new Error("replyTo must be a valid server msgid");
    if (message.replyTo !== send.replyTo || operation.replyTo !== send.replyTo) throw new Error("replyTo must match the queued message and operation");
    if (!Number.isFinite(operation.createdAt)) throw new Error("operation.createdAt required");
  }

  async queueText(send: QueueText): Promise<void> {
    await this.queueTexts([send]);
  }

  async queueTexts(sends: readonly QueueText[]): Promise<void> {
    for (const send of sends) this.assertQueueText(send);
    await this.transaction("rw", this.messages, this.operations, this.drafts, this.mediaDrafts, async () => {
      for (const send of sends) await this.addQueuedText(send);
    });
  }

  private async addQueuedText(send: QueueText): Promise<void> {
    const { message, operation } = send;

    const old = send.editOf ? await this.messages.where("[conversationId+serverId]").equals([message.conversationId, send.editOf]).first() : undefined;
    const place = send.editOf
      ? { replaces: send.editOf, ...(old ? { at: old.at ?? old.time, chain: [...(old.chain ?? []), send.editOf] } : {}) }
      : {};
    await this.messages.add({ ...message, ...place, state: operation.state, clientId: operation.id });
    await this.operations.add({ ...operation });
    const draft = await this.drafts.get(message.conversationId);

    if (clearsDraft(draft, send)) await this.drafts.delete(message.conversationId);

    if (send.mediaRevision) {
      const media = await this.mediaDrafts.get(message.conversationId);
      if (media && media.revision === send.mediaRevision) await this.mediaDrafts.delete(message.conversationId);
    }
  }

  private assertRedact(operation: Operation): void {
    required(operation?.id, "operation.id");
    if (operation.kind !== "redact" && operation.kind !== "admin-redact") throw new Error("queueRedact requires a redact operation");
    required(operation.conversationId, "operation.conversationId");
    required(operation.redactId, "operation.redactId");
    if (/[\u0000-\u0020\u007f]/.test(operation.redactId!)) throw new Error("redactId must be a server msgid");
    if (operation.state !== "queued") throw new Error("queueRedact requires a queued operation");
    if (!Number.isFinite(operation.createdAt)) throw new Error("operation.createdAt required");
  }

  async queueRedact(operation: Operation): Promise<void> {
    this.assertRedact(operation);
    await this.transaction("rw", this.operations, async () => {
      await this.operations.add({ ...operation });
    });
  }

  async applyBatch(batch: CompleteBatch): Promise<void> {
    assertBatch(batch);
    if (batch.events.length === 0 && !batch.window) return;
    await this.transaction("rw", [this.messages, this.operations, this.reactions, this.progress, this.tombstones, this.searchDocs], async () => {
      if (batch.window) await this.pruneWindow(batch);
      for (const event of batch.events) {
        if (event.type === "message") await this.applyMessage(event.message);
        else if (event.type === "reaction") await this.applyReaction(event.reaction, event.remove);
        else await this.applyRedaction(event.conversationId, event.serverId);
      }
      if (batch.checkpoint) {
        const previous = await this.progress.get(batch.conversationId);
        if (!previous || Date.parse(batch.checkpoint.time) >= Date.parse(previous.time)) {
          await this.progress.put({ ...batch.checkpoint });
        }
      }
    });
  }

  private async pruneWindow(batch: CompleteBatch): Promise<void> {
    const { after, before, keep = [] } = batch.window!;
    const lo = after === undefined ? -Infinity : Date.parse(after);
    const hi = before === undefined ? Infinity : Date.parse(before);
    if (Number.isNaN(lo) || Number.isNaN(hi)) throw new Error("Invalid history window");
    const present = new Set(keep);
    for (const event of batch.events) if (event.type === "message" && event.message.serverId) present.add(event.message.serverId);
    const gone = await this.messages.where("conversationId").equals(batch.conversationId).filter((row) => {
      if (row.state !== "confirmed" || !row.serverId || present.has(row.serverId)) return false;
      const time = Date.parse(row.time);
      return time > lo && time < hi;
    }).toArray();
    if (!gone.length) return;
    await this.messages.bulkDelete(gone.map((row) => row.id));
    await this.searchDocs.bulkDelete(gone.map((row) => searchDocId(batch.conversationId, row.serverId!)));
  }

  private async applyMessage(incoming: Message): Promise<void> {

    const tombstone = incoming.serverId && await this.tombstones.get([incoming.conversationId, incoming.serverId]);
    const existing = await this.findDuplicate(incoming);
    if (!existing) {
      if (tombstone) return;

      if (await this.messages.get(incoming.id)) {
        throw new Error(`Message id collision in ${incoming.conversationId}: ${incoming.id}`);
      }
      await this.messages.add({ ...incoming });
      await this.applyEditAssociation(incoming, incoming.id);
      await this.syncSearchDoc(incoming);
      const confirmed = await this.confirmOwnOperation(incoming, incoming.id);
      if (confirmed?.editOf) await this.enqueueEditRedaction(incoming.conversationId, confirmed.editOf);
      return;
    }
    if (!this.sameAccount(existing.authorAccount, incoming.authorAccount)) {
      throw new Error(`Message conflict in ${incoming.conversationId}: ${incoming.serverId ?? incoming.clientId}`);
    }
    if (!existing.serverId && existing.clientId && existing.text !== incoming.text) {
      throw new Error("Correlation id does not match queued content");
    }

    const deleted = !!tombstone || existing.deleted || incoming.deleted;
    const stored = { ...existing, ...incoming, id: existing.id, text: deleted ? "" : incoming.text, deleted };
    await this.messages.put(stored);
    await this.syncSearchDoc(stored);
    await this.applyEditAssociation(stored, existing.id);
    const confirmed = await this.confirmOwnOperation(incoming, existing.id);
    if (confirmed?.editOf) await this.enqueueEditRedaction(incoming.conversationId, confirmed.editOf);
  }

  private async applyEditAssociation(incoming: Message, rowId: string): Promise<void> {
    if (incoming.replaces) {
      const old = await this.messages.where("[conversationId+serverId]").equals([incoming.conversationId, incoming.replaces]).first();
      if (old && this.sameAccount(old.authorAccount, incoming.authorAccount)) {
        await this.messages.put({ ...old, deleted: true });
        await this.syncSearchDoc({ ...old, deleted: true });
        await this.anchorEdit(rowId, incoming.time, old.at ?? old.time, [...(old.chain ?? []), incoming.replaces]);
      }
    }
    if (incoming.serverId) {
      const replacement = await this.messages.where("conversationId").equals(incoming.conversationId)
        .filter((row) => row.replaces === incoming.serverId && this.sameAccount(row.authorAccount, incoming.authorAccount))
        .first();
      if (replacement) {
        const self = await this.messages.get(rowId);
        const hidden = { ...incoming, ...(self?.at ? { at: self.at, chain: self.chain } : {}), id: rowId, deleted: true };
        await this.messages.put(hidden);
        await this.syncSearchDoc(hidden);

        let at = self?.at ?? incoming.time;
        let chain = [...(self?.chain ?? []), incoming.serverId];
        let next: Message | undefined = replacement;
        for (let depth = 0; next && depth < 50; depth++) {
          if (!await this.anchorEdit(next.id, next.time, at, chain) || !next.serverId) break;
          const parent: string = next.serverId;
          chain = [...chain, parent];
          next = await this.messages.where("conversationId").equals(incoming.conversationId)
            .filter((row) => row.replaces === parent && this.sameAccount(row.authorAccount, incoming.authorAccount))
            .first();
        }
      }
    }
  }

  private async anchorEdit(rowId: string, time: string, at: string, chain: string[]): Promise<boolean> {
    const own = Date.parse(time);
    const anchor = Date.parse(at);
    if (!Number.isFinite(anchor) || (Number.isFinite(own) && anchor > own)) return false;
    await this.messages.update(rowId, { at, chain });
    return true;
  }

  private async confirmOwnOperation(incoming: Message, rowId: string): Promise<Operation | undefined> {
    if (incoming.state !== "confirmed") return undefined;
    if (!this.sameAccount(incoming.authorAccount, this.scope.account)) return undefined;
    let operation: Operation | undefined;
    if (incoming.clientId) {
      const candidate = await this.operations.get(incoming.clientId);
      if (candidate && candidate.messageId === rowId) operation = candidate;
    }
    if (!operation) operation = await this.operations.where("messageId").equals(rowId).first();
    if (!operation) return undefined;
    await this.operations.put({ ...operation, state: "confirmed", text: "" });
    return operation;
  }

  private async enqueueEditRedaction(conversationId: string, serverId: string): Promise<void> {
    const existing = await this.operations.where("conversationId").equals(conversationId)
      .filter((op) => op.kind === "redact" && op.redactId === serverId && op.state !== "failed")
      .first();
    if (existing) return;
    const id = globalThis.crypto?.randomUUID?.() ?? `redact-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    await this.operations.add({
      id, messageId: "", conversationId, kind: "redact", text: "", redactId: serverId, reason: "edited",
      state: "queued", createdAt: Date.now(),
    });
  }

  private async findDuplicate(incoming: Message): Promise<Message | undefined> {
    if (incoming.serverId) {
      const row = await this.messages
        .where("[conversationId+serverId]")
        .equals([incoming.conversationId, incoming.serverId])
        .first();
      if (row) return row;
    }

    if (incoming.clientId && this.sameAccount(incoming.authorAccount, this.scope.account)) {
      const row = await this.messages
        .where("[conversationId+clientId]")
        .equals([incoming.conversationId, incoming.clientId])
        .filter((message) => this.sameAccount(message.authorAccount, this.scope.account) && !message.serverId)
        .first();
      if (row) return row;
    }
    return undefined;
  }

  private async syncSearchDoc(row: Message): Promise<void> {
    if (!row.serverId) return;
    const id = searchDocId(row.conversationId, row.serverId);
    const body = row.text.trim();
    if (row.deleted || !body) {
      await this.searchDocs.delete(id);
      return;
    }
    await this.searchDocs.put({
      id,
      conversationId: row.conversationId,
      serverId: row.serverId,
      author: row.authorNick,
      account: row.authorAccount,
      time: row.time,
      body,
      inThread: row.replyTo ? 1 : 0,
      terms: searchTokens(body),
    });
  }

  async indexSearchEvents(conversationId: string, events: readonly ProtocolEvent[]): Promise<number> {
    let indexed = 0;
    await this.transaction("rw", this.searchDocs, this.tombstones, async () => {
      for (const event of events) {
        if (event.type !== "message") continue;
        const message = { ...event.message, conversationId };
        if (!message.serverId) continue;
        if (message.replaces) await this.searchDocs.delete(searchDocId(conversationId, message.replaces));

        if (message.deleted || await this.tombstones.get([conversationId, message.serverId])) {
          await this.searchDocs.delete(searchDocId(conversationId, message.serverId));
          continue;
        }
        await this.syncSearchDoc(message);
        indexed += 1;
      }
    });
    return indexed;
  }

  private async applyReaction(reaction: Reaction, remove: boolean): Promise<void> {
    const key: ReactionKey = [reaction.conversationId, reaction.messageServerId, reaction.account, reaction.emoji];

    const existing = await this.reactions.get(key);
    if (existing && !reactionEventWins(reaction.ordering, existing.ordering)) return;

    await this.reactions.put({ ...reaction, active: !remove });
  }

  private async applyRedaction(conversationId: string, serverId: string): Promise<void> {
    await this.tombstones.put({ conversationId, serverId });
    const row = await this.messages
      .where("[conversationId+serverId]")
      .equals([conversationId, serverId])
      .first();

    await this.searchDocs.delete(searchDocId(conversationId, serverId));
    if (row) {
      await this.messages.put({ ...row, text: "", deleted: true });
      await this.operations.where("messageId").equals(row.id).modify({ text: "" });
    }
    const pending = await this.operations.where("conversationId").equals(conversationId)
      .filter((op) => (op.kind === "redact" || op.kind === "admin-redact") && op.redactId === serverId && op.state !== "confirmed")
      .toArray();
    for (const op of pending) await this.operations.put({ ...op, state: "confirmed" });
  }
}
