// A group's icon: the favicon of its repository's homepage, fetched once by this server and
// served from here, so no browser ever loads an image from the project's site or from GitHub.
// A group without one shows the GitHub mark, which is drawn by the client.
//
// The homepage comes from the public repository on GitHub (github-app.ts). The page and the icon
// are read through the same guarded fetch link previews use (safe-fetch.ts): public addresses
// only, every redirect checked. Only https is used. The bytes must really be a PNG, JPEG, WebP or
// an ICO holding a PNG, at most 100 KB; whatever passes is decoded and written again as a small
// WebP, so nothing of the original file is ever served. A fetched SVG is left out: it can carry
// script. Any failure means no icon, never an error for whoever made the group.
//
// An admin can upload an icon instead (Admin, Groups). A PNG, JPEG or WebP goes through the same
// decode and rewrite. An uploaded SVG is kept as it is, so it is refused when it holds script,
// event handlers, embedded pages or anything loaded from outside the file, and it is only ever
// served with a sandbox policy and shown through <img>, where a browser runs no script. An
// uploaded icon stays until an admin removes it: the favicon lookup never replaces it.

import { db } from "./db.ts";
import { IMAGE_LIMITS, withDecodeTurn } from "./photo.ts";
import { fetchPublic, type FetchPublicOptions, type SafeResponse } from "./safe-fetch.ts";
import { repoHomepage, type GithubFetch } from "./github-app.ts";
import { fillGroupWebsite } from "./channel-groups.ts";

export const ICON_MAX_BYTES = 100 * 1024;
export const ICON_SIZE = 64;
export const UPLOAD_MAX_BYTES = 1024 * 1024;
export const SVG_MAX_BYTES = 100 * 1024;
const PAGE_MAX_BYTES = 512 * 1024;
const MAX_CANDIDATES = 5;

export type IconFetcher = (url: URL, options?: FetchPublicOptions) => Promise<SafeResponse>;
const allowPrivate = () => process.env.EMBED_ALLOW_PRIVATE === "true";
const scope = (slug: string) => `group-icon:${slug}`;

// The icons a page names, best first: its own icon links in page order, then its touch icon.
// Addresses are resolved against the page and kept only when they are https.
export function faviconCandidates(html: string, page: URL): URL[] {
  const found: { url: URL; rank: number }[] = [];
  for (const tag of html.match(/<link\b[^>]{0,2000}>/gi) ?? []) {
    const attr = (name: string) => new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i").exec(tag)?.slice(1).find((value) => value !== undefined) ?? "";
    const rel = attr("rel").toLowerCase().split(/\s+/);
    const href = attr("href").trim();
    if (!href || !rel.some((word) => word === "icon" || word === "apple-touch-icon")) continue;
    if (/\.svg(?:[?#]|$)/i.test(href) || /svg/i.test(attr("type")) || rel.includes("mask-icon")) continue;
    try {
      const url = new URL(href, page);
      if (url.protocol === "https:" && !url.username && !url.password) found.push({ url, rank: rel.includes("icon") ? 0 : 1 });
    } catch { /* not an address */ }
  }
  return found.sort((a, b) => a.rank - b.rank).map((item) => item.url).filter((url, index, all) => all.findIndex((other) => other.href === url.href) === index).slice(0, MAX_CANDIDATES);
}

// What the bytes are, by their own first bytes. The server's Content-Type is not believed.
export function sniffIcon(bytes: Uint8Array): "png" | "jpeg" | "webp" | "ico" | null {
  const at = (index: number) => bytes[index] ?? -1;
  if (at(0) === 0x89 && at(1) === 0x50 && at(2) === 0x4e && at(3) === 0x47) return "png";
  if (at(0) === 0xff && at(1) === 0xd8 && at(2) === 0xff) return "jpeg";
  if (at(0) === 0x52 && at(1) === 0x49 && at(2) === 0x46 && at(3) === 0x46 && at(8) === 0x57 && at(9) === 0x45 && at(10) === 0x42 && at(11) === 0x50) return "webp";
  if (at(0) === 0 && at(1) === 0 && at(2) === 1 && at(3) === 0 && at(4) > 0) return "ico";
  return null;
}

// The largest PNG inside an ICO file. Old ICO files hold bitmaps instead; those are not read.
export function pngFromIco(bytes: Uint8Array): Uint8Array | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = Math.min(view.getUint16(4, true), 32);
  let best: Uint8Array | null = null;
  for (let index = 0; index < count; index++) {
    const entry = 6 + index * 16;
    if (entry + 16 > bytes.length) break;
    const size = view.getUint32(entry + 8, true), offset = view.getUint32(entry + 12, true);
    if (offset + size > bytes.length || size < 8) continue;
    const image = bytes.subarray(offset, offset + size);
    if (sniffIcon(image) === "png" && (!best || image.length > best.length)) best = image;
  }
  return best;
}

// Fetched bytes to the small WebP that is stored, or null when they are not a usable image.
export async function iconRendition(bytes: Uint8Array, maxBytes = ICON_MAX_BYTES): Promise<Uint8Array | null> {
  if (!bytes.length || bytes.length > maxBytes) return null;
  const kind = sniffIcon(bytes);
  const source = kind === "ico" ? pngFromIco(bytes) : kind ? bytes : null;
  if (!source) return null;
  try {
    return await withDecodeTurn(async () => {
      const meta = await new Bun.Image(source, { maxPixels: IMAGE_LIMITS.maxPixels }).metadata();
      const width = Number(meta.width), height = Number(meta.height);
      if (!["png", "jpeg", "jpg", "webp"].includes(String(meta.format || "").toLowerCase()) || !(width >= 1) || !(height >= 1) || width > 4096 || height > 4096) return null;
      // Never enlarged: a 16 pixel favicon stays 16 pixels.
      const scale = Math.min(1, ICON_SIZE / Math.max(width, height));
      const image = new Bun.Image(source, { maxPixels: IMAGE_LIMITS.maxPixels }).resize(Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)), { fit: "fill" });
      return new Uint8Array(await image.webp({ quality: 90 }).toBuffer());
    });
  } catch {
    return null;
  }
}

async function fetchIconBytes(url: URL, fetcher: IconFetcher): Promise<Uint8Array | null> {
  if (url.protocol !== "https:") return null;
  try {
    const response = await fetcher(url, { accept: "image/png,image/webp,image/jpeg,image/x-icon,image/*;q=0.5", allowPrivate: allowPrivate(), timeoutMs: 6_000 });
    try {
      if (!response.ok || response.finalUrl.protocol !== "https:") return null;
      // Past the cap the read is refused, not cut short.
      return await response.bytes(ICON_MAX_BYTES);
    } finally {
      response.close();
    }
  } catch {
    return null;
  }
}

// The homepage's favicon as a stored rendition: the icons its HTML names, then /favicon.ico.
export async function fetchFavicon(homepage: string, fetcher: IconFetcher = fetchPublic): Promise<Uint8Array | null> {
  let page: URL;
  try { page = new URL(homepage); } catch { return null; }
  if (page.protocol !== "https:" || page.username || page.password) return null;
  let candidates: URL[] = [];
  let base = page;
  try {
    const response = await fetcher(page, { accept: "text/html,application/xhtml+xml", allowPrivate: allowPrivate(), timeoutMs: 6_000 });
    try {
      const type = (response.header("content-type") || "").split(";")[0]!.trim().toLowerCase();
      if (response.ok && response.finalUrl.protocol === "https:" && (type === "text/html" || type === "application/xhtml+xml")) {
        base = response.finalUrl;
        candidates = faviconCandidates(await response.text(PAGE_MAX_BYTES), base);
      }
    } finally {
      response.close();
    }
  } catch { /* the page did not answer; its /favicon.ico is still tried */ }
  for (const candidate of [...candidates, new URL("/favicon.ico", base)]) {
    const bytes = await fetchIconBytes(candidate, fetcher);
    const rendition = bytes ? await iconRendition(bytes) : null;
    if (rendition) return rendition;
  }
  return null;
}

// An uploaded SVG as it may be stored, or null. The checks are a second guard; the sandbox policy
// it is served with and the <img> it is shown in are the first.
export function cleanSvg(bytes: Uint8Array): Uint8Array | null {
  if (!bytes.length || bytes.length > SVG_MAX_BYTES) return null;
  let text: string;
  try { text = new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch { return null; }
  // Past a byte order mark, the XML declaration, a plain doctype and comments, the file opens with <svg.
  const start = (text.charCodeAt(0) === 0xfeff ? text.slice(1) : text).replace(/^\s*<\?xml[^>]*\?>/i, "").replace(/^\s*<!DOCTYPE[^>[]*>/i, "").replace(/^(\s*<!--[\s\S]*?-->)+/, "").trimStart();
  if (!/^<svg[\s>]/i.test(start)) return null;
  // No entities, script, event handlers, embedded pages or stylesheets from elsewhere.
  if (/<!ENTITY|<!DOCTYPE[^>]*\[|<script|<foreignObject|<iframe|<embed|<object|<\?xml-stylesheet|@import|javascript:|[\s"'\/]on[a-z]+\s*=/i.test(text)) return null;
  // References stay inside the file: a fragment, or a small picture carried as data.
  for (const [, target] of text.matchAll(/(?:href|src)\s*=\s*["']?\s*([^"'\s>]*)/gi)) if (!/^(#|data:image\/(png|jpeg|webp);base64,)/i.test(target ?? "")) return null;
  for (const [, target] of text.matchAll(/url\(\s*["']?\s*([^"')\s]*)/gi)) if (!(target ?? "").startsWith("#")) return null;
  return bytes;
}

// What an admin uploaded as the icon to store, or null when it is not a usable image.
export async function uploadedIcon(mime: string, bytes: Uint8Array): Promise<{ mime: string; data: Uint8Array } | null> {
  if (/^image\/svg\+xml$/i.test(mime)) {
    const svg = cleanSvg(bytes);
    return svg ? { mime: "image/svg+xml", data: svg } : null;
  }
  const webp = await iconRendition(bytes, UPLOAD_MAX_BYTES);
  return webp ? { mime: "image/webp", data: webp } : null;
}

// `by` is the admin who uploaded it, and empty for a favicon this server fetched.
function storeGroupIcon(slug: string, icon: { mime: string; data: Uint8Array }, by: string, version: number): void {
  db.transaction(() => {
    db.query("DELETE FROM uploads WHERE channel = ?").run(scope(slug));
    db.query("INSERT INTO uploads (id, nick, channel, kind, mime, data, created_at) VALUES (?, ?, ?, 'group-icon', ?, ?, ?)").run(`group-icon-${slug}`, by, scope(slug), icon.mime, icon.data, version);
    // The address is this instance's own; the version makes a new icon show at once.
    db.query("UPDATE channel_groups SET icon_url = ? WHERE slug = ?").run(`/api/groups/${slug}/icon?v=${version}`, slug);
  })();
}

export function storeUploadedGroupIcon(slug: string, icon: { mime: string; data: Uint8Array }, by: string, now = Date.now()): void {
  storeGroupIcon(slug, icon, by, now);
}

export function storedGroupIcon(slug: string): { data: Uint8Array; mime: string; version: number; uploaded: boolean } | null {
  const row = db.query("SELECT data, mime, nick, created_at FROM uploads WHERE channel = ? AND kind = 'group-icon'").get(scope(slug)) as { data: Uint8Array; mime: string; nick: string; created_at: number } | null;
  return row ? { data: row.data, mime: row.mime === "image/svg+xml" ? row.mime : "image/webp", version: row.created_at, uploaded: !!row.nick } : null;
}

export function forgetGroupIcon(slug: string): void {
  db.query("DELETE FROM uploads WHERE channel = ?").run(scope(slug));
  db.query("UPDATE channel_groups SET icon_url = '' WHERE slug = ?").run(slug);
}

// Looks the group's icon up again and stores it, or clears it when there is none. Resolves true
// when the group has an icon afterwards. It never throws: no icon is an ordinary outcome.
// An icon an admin uploaded is left alone.
export async function refreshGroupIcon(slug: string, options: { github?: GithubFetch; fetcher?: IconFetcher; now?: number } = {}): Promise<boolean> {
  try {
    const row = db.query("SELECT repo_full_name, website FROM channel_groups WHERE slug = ?").get(slug) as { repo_full_name: string; website: string } | null;
    if (!row) return false;
    // The same homepage also fills an empty website, so it is read even beside an uploaded icon.
    const uploaded = !!storedGroupIcon(slug)?.uploaded;
    if (uploaded && row.website) return true;
    const homepage = row.repo_full_name ? await repoHomepage(row.repo_full_name, options.github) : null;
    const icon = homepage && !uploaded ? await fetchFavicon(homepage, options.fetcher) : null;
    // The group can be gone, or point at another repository, by the time the fetch is back.
    const current = db.query("SELECT repo_full_name FROM channel_groups WHERE slug = ?").get(slug) as { repo_full_name: string } | null;
    if (!current || current.repo_full_name !== row.repo_full_name) return false;
    if (homepage) fillGroupWebsite(slug, homepage);
    // An admin can have uploaded one while the fetch was out.
    if (storedGroupIcon(slug)?.uploaded) return true;
    if (!icon) { forgetGroupIcon(slug); return false; }
    storeGroupIcon(slug, { mime: "image/webp", data: icon }, "", options.now ?? Date.now());
    return true;
  } catch (error) {
    console.error(`group icon for ${slug} failed:`, error instanceof Error ? error.message : error);
    return false;
  }
}
