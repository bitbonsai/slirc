import { type IrcMessage } from "@client/irc.ts";

export type TypingValue = "active" | "paused" | "done";

const TYPING_TAGS = ["+typing", "+draft/typing"] as const;
const TYPING_VALUES = new Set<string>(["active", "paused", "done"]);

export function typingValue(tags: Record<string, string | undefined>): TypingValue | null {
  for (const tag of TYPING_TAGS) {
    const raw = tags[tag];
    if (raw === undefined) continue;
    return TYPING_VALUES.has(raw) ? raw as TypingValue : null;
  }
  return null;
}

export function typingLine(target: string, value: TypingValue): string {
  return `@+typing=${value} TAGMSG ${target}`;
}

export function typingAccount(message: IrcMessage): string {
  return String(message.tags.account ?? "").trim();
}

export interface TypingOptions {

  self: () => string;

  isAuthorized: (conversationId: string) => boolean;

  current: () => string | null;

  label?: (account: string) => string;

  send: (value: TypingValue) => void;
  ttlMs?: number;
  refreshMs?: number;
  idleMs?: number;
  maxTypers?: number;
  now?: () => number;
}

export function createTypingIndicators(reactive: <T extends object>(value: T) => T, options: TypingOptions) {
  const self = options.self;
  const isAuthorized = options.isAuthorized;
  const current = options.current;
  const label = options.label ?? ((account: string) => account);
  const send = options.send;
  const ttlMs = options.ttlMs ?? 6_000;
  const refreshMs = options.refreshMs ?? 3_000;
  const idleMs = options.idleMs ?? 4_000;
  const maxTypers = options.maxTypers ?? 6;
  const now = options.now ?? (() => Date.now());

  let buckets = new Map<string, Map<string, number>>();
  const expiryTimers = new Map<string, ReturnType<typeof setTimeout>>();
  let localState: "active" | "paused" | null = null;
  let lastActiveAt = 0;
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  const local = reactive({ byConversation: {} as Record<string, string[]> });

  function timerKey(conversationId: string, account: string): string {
    return `${conversationId}\n${account}`;
  }

  function clearExpiry(conversationId: string, account: string): void {
    const key = timerKey(conversationId, account);
    const timer = expiryTimers.get(key);
    if (timer) { clearTimeout(timer); expiryTimers.delete(key); }
  }

  function publish(conversationId: string): void {
    const bucket = buckets.get(conversationId);
    const next = { ...local.byConversation };
    if (bucket?.size) next[conversationId] = [...bucket.keys()].reverse();
    else delete next[conversationId];
    local.byConversation = next;
  }

  function remove(conversationId: string, account: string): boolean {
    const bucket = buckets.get(conversationId);
    if (!bucket?.delete(account)) return false;
    clearExpiry(conversationId, account);
    if (!bucket.size) buckets.delete(conversationId);
    publish(conversationId);
    return true;
  }

  function expire(conversationId: string, account: string): void {

    clearExpiry(conversationId, account);
    const bucket = buckets.get(conversationId);
    if (bucket?.has(account)) remove(conversationId, account);
  }

  function armExpiry(conversationId: string, account: string): void {
    const key = timerKey(conversationId, account);
    const existing = expiryTimers.get(key);
    if (existing) clearTimeout(existing);
    expiryTimers.set(key, setTimeout(() => expire(conversationId, account), ttlMs));
  }

  function observe(conversationId: string, account: string, value: TypingValue | null): void {
    if (!value) return;
    const who = String(account || "").trim().toLowerCase();
    if (!who || who === String(self() || "").trim().toLowerCase()) return;
    if (!isAuthorized(conversationId)) return;
    if (value !== "active") { remove(conversationId, who); return; }
    let bucket = buckets.get(conversationId);
    if (!bucket) { bucket = new Map(); buckets.set(conversationId, bucket); }

    if (!bucket.has(who) && bucket.size >= maxTypers) {
      const oldest = bucket.keys().next().value;
      if (oldest !== undefined) { bucket.delete(oldest); clearExpiry(conversationId, oldest); }
    }
    bucket.delete(who);
    bucket.set(who, now() + ttlMs);
    armExpiry(conversationId, who);
    publish(conversationId);
  }

  function observeMessage(conversationId: string, message: IrcMessage): void {
    observe(conversationId, typingAccount(message), typingValue(message.tags));
  }

  function clear(conversationId: string, account: string): void {
    remove(conversationId, String(account || "").trim().toLowerCase());
  }

  function clearConversation(conversationId: string): void {
    const bucket = buckets.get(conversationId);
    if (!bucket) return;
    for (const account of bucket.keys()) clearExpiry(conversationId, account);
    buckets.delete(conversationId);
    publish(conversationId);
  }

  function clearAll(): void {
    for (const timer of expiryTimers.values()) clearTimeout(timer);
    expiryTimers.clear();
    buckets = new Map();
    local.byConversation = {};
  }

  function armIdle(): void {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      idleTimer = null;
      if (localState !== "active") return;
      localState = "paused";
      send("paused");
    }, idleMs);
  }

  function active(): void {
    const at = now();
    if (localState === "active" && at - lastActiveAt < refreshMs) { armIdle(); return; }
    lastActiveAt = at;
    localState = "active";
    armIdle();
    send("active");
  }

  function noteTyping(text: string): void {
    if (String(text ?? "").trim()) active();
    else stopTyping();
  }

  function stopTyping(): void {
    if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
    if (localState === null) return;
    localState = null;
    lastActiveAt = 0;
    send("done");
  }

  function reset(): void {
    stopLocal();
    clearAll();
  }

  function stopLocal(): void {
    if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
    localState = null;
    lastActiveAt = 0;
  }

  function accounts(): string[] {
    const conversationId = current();
    return conversationId ? local.byConversation[conversationId] ?? [] : [];
  }

  function statusText(): string {
    const list = accounts().map(label);
    if (list.length === 0) return "";
    if (list.length === 1) return `${list[0]} is typing`;
    if (list.length === 2) return `${list[0]} and ${list[1]} are typing`;
    return `${list.length} people are typing`;
  }

  return Object.assign(local, {
    observe, observeMessage, clear, clearConversation, clearAll,
    noteTyping, stopTyping, reset, destroy: reset,
    accounts, statusText, label,
  });
}
