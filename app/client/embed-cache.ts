import { embedMetaFromResponse, type EmbedMeta } from "@client/embed.ts";

type Store = Pick<Storage, "getItem" | "setItem">;
type Entry = { meta: EmbedMeta; at: number };

export const EMBED_CACHE_LIMIT = 300;

export const EMBED_CACHE_MAX_AGE = 7 * 24 * 60 * 60 * 1000;

const keyFor = (accountId: string): string => `slirc2-embeds:${accountId}`;
const storage = (): Store | null => { try { return typeof localStorage === "undefined" ? null : localStorage; } catch { return null; } };

function readEntries(accountId: string, store: Store | null, now: number): Record<string, Entry> {
  if (!accountId || !store) return {};
  let raw: unknown;
  try { raw = JSON.parse(store.getItem(keyFor(accountId)) ?? "{}"); } catch { return {}; }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const entries: Record<string, Entry> = {};
  for (const [url, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!/^https?:\/\//.test(url) || !value || typeof value !== "object") continue;
    const at = (value as { at?: unknown }).at;
    if (typeof at !== "number" || !(now - at < EMBED_CACHE_MAX_AGE)) continue;

    const meta = embedMetaFromResponse((value as { meta?: unknown }).meta);
    if (meta) entries[url] = { meta, at };
  }
  return entries;
}

export function cachedEmbeds(accountId: string, store: Store | null = storage(), now = Date.now()): Record<string, EmbedMeta> {
  return Object.fromEntries(Object.entries(readEntries(accountId, store, now)).map(([url, entry]) => [url, entry.meta]));
}

export function rememberEmbed(accountId: string, url: string, meta: EmbedMeta, store: Store | null = storage(), now = Date.now()): void {
  if (!accountId || !store) return;
  const entries = readEntries(accountId, store, now);
  delete entries[url];
  entries[url] = { meta, at: now };

  const urls = Object.keys(entries);
  for (const old of urls.slice(0, Math.max(0, urls.length - EMBED_CACHE_LIMIT))) delete entries[old];
  try { store.setItem(keyFor(accountId), JSON.stringify(entries)); } catch { }
}
