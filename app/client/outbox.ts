import {
  deliveryState,
  scopeKey,
  type DeliveryEvent,
  type Operation,
  type QueueText,
  type SendState,
} from "./model.ts";
import type { ClientDatabase } from "./db.ts";

export class SendRefusedError extends Error {
  readonly refused = true;
  constructor(message = "send refused") {
    super(message);
    this.name = "SendRefusedError";
  }
}

function isRefused(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { refused?: unknown }).refused === true;
}

export interface OutboxTransport {

  sendText(operation: Operation): void | Promise<void>;

  sendRedact?(operation: Operation): void | Promise<void>;

  sendAdminRedact?(operation: Operation): void | Promise<void>;
}

export interface OutboxLockManager {
  request(name: string, options: { mode: "exclusive" }, callback: () => Promise<void> | void): Promise<void>;
}

export interface OutboxStatus {
  owner: boolean;
  sendingEnabled: boolean;
  reason?: string;
}

export interface OutboxReadiness {
  isReady(conversationId: string): boolean;
}

export interface Outbox {

  start(): Promise<void>;
  stop(): void;
  enqueueText(send: QueueText): Promise<{ operationId: string }>;

  enqueueTexts(sends: readonly QueueText[]): Promise<{ operationIds: string[] }>;

  enqueueRedact(operation: Operation): Promise<{ operationId: string }>;
  rejectRedact(redactId: string, reason: string): Promise<void>;
  rejectText(operationId: string, reason: string): Promise<void>;

  notifyReady(): Promise<void>;

  onDisconnected(): Promise<void>;

  resendUncertain(operationId: string, consent: { duplicateRiskAccepted: boolean }): Promise<void>;

  cancel(operationId: string): Promise<void>;
  flush(): Promise<void>;
  status(): OutboxStatus;
}

export interface OutboxOptions {
  db: ClientDatabase;
  transport: OutboxTransport;
  isReady: OutboxReadiness["isReady"];
  locks?: OutboxLockManager | null;
  BroadcastChannelImpl?: typeof BroadcastChannel | null;

  onStalled?: (conversationIds: string[]) => void;

  sweepMs?: number;
}

function defaultLocks(): OutboxLockManager | null {
  return typeof navigator !== "undefined" && navigator.locks
    ? (navigator.locks as unknown as OutboxLockManager)
    : null;
}

function defaultBroadcast(): typeof BroadcastChannel | null {
  return typeof BroadcastChannel !== "undefined" ? BroadcastChannel : null;
}

export function createOutbox({
  db,
  transport,
  isReady,
  locks = defaultLocks(),
  BroadcastChannelImpl = defaultBroadcast(),
  onStalled,
  sweepMs = 2_000,
}: OutboxOptions): Outbox {
  const channelName = `slirc-outbox:${scopeKey(db.scope)}`;
  const bc = BroadcastChannelImpl ? new BroadcastChannelImpl(channelName) : null;

  let isOwner = false;
  let stopped = false;
  let started = false;
  let failure: string | undefined;
  let releaseLock: (() => void) | null = null;
  let flushing: Promise<void> | null = null;
  let sweepTimer: ReturnType<typeof setInterval> | null = null;
  let acquireResolve: () => void = () => {};
  const acquired = new Promise<void>((resolve) => {
    acquireResolve = resolve;
  });

  async function transition(operationId: string, event: DeliveryEvent, error?: string): Promise<boolean> {
    return db.transaction("rw", db.operations, db.messages, async () => {
      const operation = await db.operations.get(operationId);
      if (!operation) return false;
      let next: SendState;
      try {
        next = deliveryState(operation.state, event);
      } catch {
        return false;
      }
      if (next === "saving") return false;
      const message = await db.messages.get(operation.messageId);
      await db.operations.put({ ...operation, state: next, error, attemptedAt: event === "begin-send" ? Date.now() : operation.attemptedAt });
      if (message) await db.messages.put({ ...message, state: next, error });
      return true;
    });
  }

  async function rejectRedact(redactId: string, reason: string): Promise<void> {
    const pending = await db.operations.filter((op) => op.kind === "redact" && op.redactId === redactId && op.state === "sending").toArray();
    for (const operation of pending) await transition(operation.id, "rejected", reason);
  }

  async function rejectText(operationId: string, reason: string): Promise<void> {
    const operation = await db.operations.get(operationId);
    if (operation && operation.kind !== "redact" && operation.state === "sending") await transition(operationId, "rejected", reason);
  }

  async function recoverSending(): Promise<void> {
    const inFlight = await db.operations.filter((op) => op.state === "sending").toArray();
    for (const operation of inFlight) {
      await transition(operation.id, "disconnected", "delivery uncertain");
    }
  }

  async function sendQueued(operationId: string): Promise<void> {

    const claimed = await transition(operationId, "begin-send");
    if (!claimed) return;
    const operation = await db.operations.get(operationId);
    if (!operation || operation.state !== "sending") return;

    if (stopped || !isOwner || !isReady(operation.conversationId)) {
      await transition(operationId, "disconnected", "delivery uncertain");
      return;
    }
    try {
      if (operation.kind === "redact") {
        if (!transport.sendRedact) throw new SendRefusedError("message redaction not supported by this server");
        await transport.sendRedact(operation);
      } else if (operation.kind === "admin-redact") {
        if (!transport.sendAdminRedact) throw new SendRefusedError("admin delete is not available");
        await transport.sendAdminRedact(operation);
      } else {
        await transport.sendText(operation);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : "send failed";
      if (isRefused(error)) await transition(operationId, "rejected", message);
      else await transition(operationId, "disconnected", "delivery uncertain");
    }
  }

  async function flushOnce(): Promise<void> {
    if (!isOwner || stopped) return;
    const attempted = new Set<string>();
    for (;;) {
      if (!isOwner || stopped) return;

      const operations = await db.operations.toArray();
      const queued = operations.filter((op) => op.state === "queued");
      const next = queued
        .filter((op) => isReady(op.conversationId))
        .sort((a, b) => a.createdAt - b.createdAt)[0];
      if (!next) {

        const stalled = [...new Set(queued.filter((op) => !isReady(op.conversationId)).map((op) => op.conversationId))];
        if (stalled.length) signalStalled(stalled);
        return;
      }
      if (attempted.has(next.id)) return;
      attempted.add(next.id);
      await sendQueued(next.id);
    }
  }

  function flush(): Promise<void> {
    if (!flushing) flushing = flushOnce().finally(() => { flushing = null; });
    return flushing;
  }

  function backgroundFlush(): void {
    void flush().catch((error) => {
      failure = error instanceof Error ? error.message : String(error);
      stop();
    });
  }

  async function start(): Promise<void> {
    if (stopped) return;
    if (started) return acquired;
    started = true;
    if (!locks) {
      acquireResolve();
      return;
    }
    void locks.request(channelName, { mode: "exclusive" }, async () => {
      if (stopped) return;
      isOwner = true;
      const held = new Promise<void>((resolve) => { releaseLock = resolve; });
      try {
        await recoverSending();
        acquireResolve();
        if (!stopped) {

          if (sweepMs > 0) sweepTimer = setInterval(() => { if (isOwner && !stopped) backgroundFlush(); }, sweepMs);
          backgroundFlush();
        }
        await held;
      } finally {
        isOwner = false;
      }
    }).catch((error) => {
      failure = error instanceof Error ? error.message : String(error);
      stop();
    });
    await acquired;
  }

  function signalStalled(conversationIds: string[]): void {
    if (!onStalled) return;
    try { onStalled(conversationIds); } catch { }
  }

  function stop(): void {
    stopped = true;
    isOwner = false;
    if (sweepTimer !== null) { clearInterval(sweepTimer); sweepTimer = null; }
    bc?.close();
    const release = releaseLock;
    releaseLock = null;

    if (flushing) void flushing.then(() => release?.(), () => release?.());
    else release?.();
    acquireResolve();
  }

  async function enqueueText(send: QueueText): Promise<{ operationId: string }> {
    await enqueueTexts([send]);
    return { operationId: send.operation.id };
  }

  async function enqueueTexts(sends: readonly QueueText[]): Promise<{ operationIds: string[] }> {
    await db.queueTexts(sends);
    try { bc?.postMessage({ type: "nudge" }); } catch { }
    if (isOwner) backgroundFlush();
    return { operationIds: sends.map((send) => send.operation.id) };
  }

  async function enqueueRedact(operation: Operation): Promise<{ operationId: string }> {
    await db.queueRedact(operation);
    try { bc?.postMessage({ type: "nudge" }); } catch { }
    if (isOwner) backgroundFlush();
    return { operationId: operation.id };
  }

  async function notifyReady(): Promise<void> {
    await flush();
  }

  async function onDisconnected(): Promise<void> {
    if (!isOwner) return;
    const inFlight = await db.operations.filter((op) => op.state === "sending").toArray();
    for (const operation of inFlight) {
      await transition(operation.id, "disconnected", "delivery uncertain");
    }
  }

  async function resendUncertain(
    operationId: string,
    consent: { duplicateRiskAccepted: boolean },
  ): Promise<void> {
    if (!consent?.duplicateRiskAccepted) throw new Error("duplicate-risk consent required to resend");
    const existing = await db.operations.get(operationId);
    if (!existing) return;
    if (!isReady(existing.conversationId)) throw new Error("recovery not complete for this conversation");
    const changed = await db.transaction("rw", db.operations, db.messages, async () => {
      const operation = await db.operations.get(operationId);
      if (!operation || operation.state !== "uncertain") return false;
      const next = deliveryState(operation.state, "explicit-resend-after-recovery") as Exclude<SendState, "saving">;
      const message = await db.messages.get(operation.messageId);
      await db.operations.put({ ...operation, state: next, error: undefined, attemptedAt: undefined });
      if (message) await db.messages.put({ ...message, state: next, error: undefined });
      return true;
    });
    if (changed) {
      try { bc?.postMessage({ type: "nudge" }); } catch { }
      await flush();
    }
  }

  async function cancel(operationId: string): Promise<void> {
    const changed = await db.transaction("rw", db.operations, db.messages, async () => {
      const operation = await db.operations.get(operationId);
      if (!operation || operation.state === "confirmed") return false;
      const message = await db.messages.get(operation.messageId);
      const state = operation.state === "sending" || operation.state === "uncertain" ? "uncertain" : "failed";
      const error = state === "uncertain" ? "cancelled; delivery uncertain" : "cancelled";
      await db.operations.put({ ...operation, state, error });
      if (message) await db.messages.put({ ...message, state, error });
      return true;
    });
    if (changed) await flush();
  }

  function status(): OutboxStatus {
    if (!locks) {
      return {
        owner: false,
        sendingEnabled: false,
        reason: "Web Locks unavailable; sending disabled",
      };
    }
    return { owner: isOwner, sendingEnabled: !stopped && !failure, reason: failure };
  }

  if (bc) {
    bc.onmessage = (event: MessageEvent) => {

      if (!stopped && event.data?.type === "nudge" && isOwner) backgroundFlush();
    };
  }

  return {
    start,
    stop,
    enqueueText,
    enqueueTexts,
    enqueueRedact,
    rejectRedact,
    rejectText,
    notifyReady,
    onDisconnected,
    resendUncertain,
    cancel,
    flush,
    status,
  };
}
