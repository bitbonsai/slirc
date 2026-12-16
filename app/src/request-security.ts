import { isIP } from "node:net";
import { getConnInfo } from "hono/bun";

export function configuredAppOrigin(env: NodeJS.ProcessEnv = process.env): string {
  const configured = env.APP_ORIGIN?.trim();
  if (configured) {
    try {
      const url = new URL(configured);
      if (url.protocol === "http:" || url.protocol === "https:") return url.origin;
    } catch {

    }
  }
  const host = env.APP_HOST?.trim();
  if (host) {
    try {
      return new URL(`https://${host}`).origin;
    } catch {

    }
  }
  throw new Error("APP_ORIGIN or APP_HOST required");
}

const CONTROL = /[\u0000-\u001f\u007f]/;

const BACKSLASH = /\\/;

export function threadUrl(raw: unknown, origin = configuredAppOrigin()): string {
  if (typeof raw !== "string") return "";
  const value = raw.slice(0, 600);
  if (!value || CONTROL.test(value) || BACKSLASH.test(value)) return "";
  try {
    const url = new URL(value);
    if (url.username || url.password) return "";
    if (url.protocol !== "http:" && url.protocol !== "https:") return "";
    return url.origin === origin ? url.href : "";
  } catch {

  }
  if (!value.startsWith("/") || value.startsWith("//")) return "";
  try {
    return new URL(value, origin).origin === origin ? value : "";
  } catch {
    return "";
  }
}

export function trustedProxies(value = process.env.SLIRC_TRUSTED_PROXIES): Set<string> {
  const set = new Set<string>();
  for (const entry of (value || "").split(",")) {
    const trimmed = entry.trim();
    if (trimmed) set.add(trimmed);
  }
  return set;
}

type ConnContext = { env?: unknown; req: { header: (name: string) => string | undefined } };

function socketAddress(c: ConnContext): string | null {
  try {
    const remote = getConnInfo(c as Parameters<typeof getConnInfo>[0]).remote;
    return remote.address && remote.address.trim() ? remote.address.trim() : null;
  } catch {
    return null;
  }
}

export function peerKey(c: ConnContext, trusted = trustedProxies()): string {

  const raw = socketAddress(c);
  const peer = raw?.replace(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i, "$1") ?? null;
  if (!peer) return "local";
  if (!trusted.has(peer)) return addressBucket(peer);
  const last = c.req.header("X-Forwarded-For")?.split(",").at(-1)?.trim();
  return addressBucket(last && isIP(last) ? last : peer);
}

export function addressBucket(address: string): string {
  if (isIP(address) !== 6) return address;
  const mapped = address.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i);
  if (mapped) return mapped[1]!;
  const [head = "", tail = ""] = address.toLowerCase().split("%", 1)[0]!.split("::");
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const groups = address.includes("::") ? [...left, ...Array(8 - left.length - right.length).fill("0"), ...right] : left;
  return `${groups.slice(0, 4).map((group) => group.replace(/^0+(?=.)/, "")).join(":")}::/64`;
}

export interface LimiterOptions {
  limit: number;
  windowMs?: number;

  maxKeys?: number;
}

export interface Limiter {

  check(key: string, now?: number): boolean;
  sweep(now?: number): void;
  reset(): void;
  size(): number;
}

const limiters = new Set<Limiter>();

export function createLimiter({ limit, windowMs = 60 * 60_000, maxKeys = 4096 }: LimiterOptions): Limiter {
  const buckets = new Map<string, number[]>();
  const prune = (key: string, now: number): number[] | undefined => {
    const times = buckets.get(key);
    if (!times) return undefined;
    const live = times.filter((time) => time > now - windowMs);
    if (live.length) {
      buckets.set(key, live);
      return live;
    }
    buckets.delete(key);
    return undefined;
  };
  const limiter: Limiter = {
    check(key, now = Date.now()) {
      const existing = prune(key, now);
      if (existing && existing.length >= limit) return false;
      if (!existing && buckets.size >= maxKeys) {

        limiter.sweep(now);
        while (buckets.size >= maxKeys) buckets.delete(buckets.keys().next().value!);
      }
      const times = existing ?? [];
      times.push(now);
      buckets.set(key, times);
      return true;
    },
    sweep(now = Date.now()) {
      for (const key of [...buckets.keys()]) prune(key, now);
    },
    reset() {
      buckets.clear();
    },
    size() {
      return buckets.size;
    },
  };
  limiters.add(limiter);
  return limiter;
}

export function resetRateLimits(): void {
  for (const limiter of limiters) limiter.reset();
}

export function allowedClientOrigins(value = process.env.SLIRC_ALLOWED_CLIENT_ORIGINS): Set<string> {
  const set = new Set<string>();
  for (const entry of (value || "").split(",")) {
    const trimmed = entry.trim();
    if (!trimmed) continue;
    try {
      const url = new URL(trimmed);
      if ((url.protocol === "http:" || url.protocol === "https:") && !url.username && !url.password && url.origin === trimmed) {
        set.add(url.origin);
      }
    } catch {

    }
  }
  return set;
}

const SLIRC_APP_SUBDOMAIN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.slirc\.app$/i;

export function isAllowedClientOrigin(
  origin: string | null | undefined,
  options: { env?: NodeJS.ProcessEnv; dev?: boolean } = {},
): boolean {
  if (!origin) return false;
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }
  if (url.origin !== origin || url.username || url.password) return false;
  if (url.protocol === "https:" && !url.port) {
    const host = url.hostname.toLowerCase();
    if (host === "app.slirc.org" || SLIRC_APP_SUBDOMAIN.test(host)) return true;
  }
  const env = options.env ?? process.env;
  if (allowedClientOrigins(env.SLIRC_ALLOWED_CLIENT_ORIGINS).has(url.origin)) return true;
  const isDev = options.dev ?? (env.NODE_ENV === "development" || env.SLIRC_DEV_PROFILE === "slirc2" || env.MAGIC_LINK_LOG === "true");
  if (isDev && url.protocol === "http:" && url.hostname.toLowerCase() === "localhost") return true;
  return false;
}
