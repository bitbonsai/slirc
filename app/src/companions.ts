import { createHmac, timingSafeEqual } from "node:crypto";
import { db } from "./db.ts";
import { ircKey } from "./irc-key.ts";
import { CONTROL_CHARS, type CompanionLink } from "../shared/companions.ts";

// The instance's companion apps: an admin's small list of links to outside apps, one JSON row in
// meta (no table). Slirc never runs them; it renders a link, forwards one slash command through
// the guarded fetch, and mints a short-lived token so a companion can trust who is asking.
const KEY = "companions_config";
const MAX_COMPANIONS = 12;
const SLUG = /^[a-z0-9][a-z0-9-]{0,31}$/;
const COMMAND = /^[a-z][a-z0-9-]{0,31}$/;
const ICON = /^[a-z0-9-]{1,32}$/;

// An admin's URL, or a why-not. Browsers strip control characters from a URL and disagree about
// backslashes (`/\host` becomes `//host`), so both are refused before the parser sees the value.
export function companionUrlError(value: string): string | null {
  const url = value.trim();
  if (!url) return "Enter a URL.";
  if (url.length > 300) return "Keep the URL under 300 characters.";
  if (CONTROL_CHARS.test(url)) return "Remove the control characters from the URL.";
  if (url.includes("\\")) return "Remove the backslashes from the URL.";
  if (url.startsWith("/")) return /^\/apps\/[a-z0-9][a-z0-9-]{0,63}\/?$/.test(url) ? null : "A relative URL must be /apps/<slug>.";
  let parsed: URL;
  try { parsed = new URL(url); } catch { return "Enter an https:// URL."; }
  if (parsed.protocol !== "https:") return "Companions must use https:// URLs.";
  if (parsed.username || parsed.password) return "Remove the credentials from the URL.";
  if (!parsed.hostname) return "Enter an https:// URL.";
  return null;
}

function cleanEntry(raw: unknown): CompanionLink | string {
  const entry = (raw && typeof raw === "object" ? raw : null) as Record<string, unknown> | null;
  if (!entry) return "Each companion needs a slug, a label and a URL.";
  const slug = typeof entry.slug === "string" ? entry.slug.trim().toLowerCase() : "";
  if (!SLUG.test(slug)) return `${slug || "That slug"} is not a slug. Use lowercase letters, numbers and dashes.`;
  const label = typeof entry.label === "string" ? entry.label.trim().slice(0, 60) : "";
  if (!label) return `Give ${slug} a label.`;
  const url = typeof entry.url === "string" ? entry.url.trim() : "";
  const urlError = companionUrlError(url);
  if (urlError) return `${label}: ${urlError}`;
  const command = typeof entry.slashCommand === "string" ? entry.slashCommand.trim().replace(/^\//, "").toLowerCase() : "";
  if (command && !COMMAND.test(command)) return `${label}: the slash command must be one word of lowercase letters, numbers and dashes.`;
  const icon = typeof entry.icon === "string" ? entry.icon.trim().toLowerCase() : "";
  if (icon && !ICON.test(icon)) return `${label}: the icon must be a Lucide name, like external-link.`;
  return { slug, label, url, slashCommand: command || null, icon: icon || null };
}

// A saved list, or a why-not. Slugs and slash commands are unique: a duplicate would render two
// rows for one app and send one command to whichever entry came first.
export function cleanCompanions(value: unknown): CompanionLink[] | string {
  if (!Array.isArray(value)) return "Expected a list of companions.";
  const list = value;
  if (list.length > MAX_COMPANIONS) return `Keep the list to ${MAX_COMPANIONS} companions.`;
  const companions: CompanionLink[] = [];
  const slugs = new Set<string>();
  const commands = new Set<string>();
  for (const raw of list) {
    const entry = cleanEntry(raw);
    if (typeof entry === "string") return entry;
    if (slugs.has(entry.slug)) return `${entry.slug} appears twice.`;
    if (entry.slashCommand && commands.has(entry.slashCommand)) return `/${entry.slashCommand} is used twice.`;
    slugs.add(entry.slug);
    if (entry.slashCommand) commands.add(entry.slashCommand);
    companions.push(entry);
  }
  return companions;
}

export function instanceCompanions(): CompanionLink[] {
  const row = db.query("SELECT value FROM meta WHERE key = ?").get(KEY) as { value: string } | null;
  if (!row) return [];
  try {
    const companions = cleanCompanions(JSON.parse(row.value));
    return typeof companions === "string" ? [] : companions;
  } catch { return []; }
}

export function saveCompanions(body: unknown): { companions: CompanionLink[] } | { error: string } {
  const incoming = (body && typeof body === "object" ? body : {}) as { companions?: unknown };
  const companions = cleanCompanions(incoming.companions);
  if (typeof companions === "string") return { error: companions };
  if (companions.length) db.query("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(KEY, JSON.stringify(companions));
  else db.query("DELETE FROM meta WHERE key = ?").run(KEY);
  return { companions };
}

export function companionBySlug(slug: string): CompanionLink | undefined {
  return instanceCompanions().find((companion) => companion.slug === slug);
}

// {slug}, {room} and {args} are filled in and encoded: a room name starts with `#`, and arguments
// are whatever someone typed, so neither can be pasted into a URL raw.
export function companionUrl(companion: CompanionLink, values: { room?: string; args?: string }): string {
  const replace = (_match: string, key: string) => encodeURIComponent(key === "slug" ? companion.slug : key === "room" ? values.room ?? "" : values.args ?? "");
  return companion.url.replace(/\{(slug|room|args)\}/g, replace);
}

// What a companion said, as one plain line: control characters and line breaks would break the
// IRC line and the message segment markup, so the reply is squashed before it is posted.
export function companionReplyText(raw: string): string {
  return raw.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 400);
}

// Two domain separators off the IRC key: a handoff token and a command signature can never
// verify as each other, and neither reveals the key it is derived from.
const handoffKey = () => createHmac("sha256", ircKey()).update("slirc-companion-handoff-v1").digest();
const commandKey = () => createHmac("sha256", ircKey()).update("slirc-companion-command-v1").digest();
const b64 = (buffer: Buffer | string) => Buffer.from(buffer).toString("base64url");

export const HANDOFF_TTL_MS = 60_000;

export interface HandoffClaims {
  /** Immutable account id. */
  sub: string;
  nick: string;
  role: string;
  channels: string[];
  /** The companion slug the token was minted for. */
  aud: string;
  exp: number;
}

export function mintHandoffToken(claims: Omit<HandoffClaims, "exp">, now = Date.now(), ttlMs = HANDOFF_TTL_MS): { token: string; exp: number } {
  const exp = now + ttlMs;
  const body = b64(JSON.stringify({ ...claims, exp }));
  return { token: `${body}.${b64(createHmac("sha256", handoffKey()).update(body).digest())}`, exp };
}

// The companion's side of the handoff: signature first, then audience and expiry. Unsigned,
// tampered, expired or other-audience tokens are all null.
export function verifyHandoffToken(token: string, options: { aud?: string; now?: number } = {}): HandoffClaims | null {
  const [body, signature, extra] = String(token ?? "").split(".");
  if (!body || !signature || extra !== undefined) return null;
  const expected = createHmac("sha256", handoffKey()).update(body).digest();
  const actual = Buffer.from(signature, "base64url");
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;
  let claims: HandoffClaims;
  try { claims = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as HandoffClaims; }
  catch { return null; }
  if (!claims || typeof claims.sub !== "string" || typeof claims.aud !== "string" || typeof claims.exp !== "number") return null;
  if (options.aud && claims.aud !== options.aud) return null;
  if (claims.exp <= (options.now ?? Date.now())) return null;
  return claims;
}

// The guarded fetch cannot carry a custom header, so a forwarded command signs its query string
// instead: sig = HMAC(slug, timestamp, args). A companion recomputes it with the same key.
export function signCompanionCommand(slug: string, args: string, at = Date.now()): { ts: number; sig: string } {
  const ts = at;
  const sig = createHmac("sha256", commandKey()).update(`${slug}\n${ts}\n${args}`).digest("base64url");
  return { ts, sig };
}
