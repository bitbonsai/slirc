// Incoming webhooks: an admin binds a secret URL to one channel, and anything that can POST (curl,
// Sentry, Grafana, a Slack or Discord integration) posts into it through the shared `hook` bot.
// This file owns the rows, the secret check and turning a payload into one message.

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { db } from "./db.ts";
import { channelInfo, isOpenChannel, normalized } from "./rooms.ts";

export const MAX_BODY_BYTES = 16 * 1024;
// Ergo's multiline limits are 4096 bytes and 100 lines; leave room for the label and the batch.
export const MAX_MESSAGE_BYTES = 3_800;
export const MAX_MESSAGE_LINES = 90;
const MAX_LABEL = 40;

export type Webhook = { id: string; channel: string; label: string; createdAt: number; lastUsedAt: number | null };
type Row = { id: string; channel: string; label: string; secret_hash: string; created_at: number; last_used_at: number | null; disabled_at: number | null };

const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");
const view = (row: Row): Webhook => ({ id: row.id, channel: row.channel, label: row.label, createdAt: row.created_at, lastUsedAt: row.last_used_at });

// A label is shown in bold before every message: one line, no control characters.
export function cleanLabel(value: unknown): string {
  return typeof value === "string" ? value.replace(/[\x00-\x1f\x7f*]+/g, " ").replace(/\s+/g, " ").trim().slice(0, MAX_LABEL).trim() : "";
}

// Webhooks post into ordinary channels only: never a DM, a group DM, a thread or an archived room.
export function webhookTarget(value: unknown): string | null {
  if (typeof value !== "string" || !value.trim()) return null;
  const channel = normalized(value.trim().startsWith("#") ? value.trim() : `#${value.trim()}`);
  if (/^#(?:dm|t|g)-/i.test(channel)) return null;
  if (db.query("SELECT 1 FROM threads WHERE channel = ?").get(channel)) return null;
  const info = channelInfo(channel);
  if (!info) return isOpenChannel(channel) ? channel : null;
  if (info.visibility === "direct" || info.isGroup || info.archived) return null;
  return channel;
}

// Channels the Admin page offers in its picker.
export function webhookChannels(): string[] {
  const rows = db.query("SELECT channel FROM channels WHERE visibility <> 'direct' AND archived_at IS NULL AND COALESCE(is_group, 0) = 0 ORDER BY channel").all() as { channel: string }[];
  const open = (process.env.OPEN_CHANNELS || "").split(",").map((channel) => normalized(channel.trim())).filter((channel) => channel.length > 1);
  return [...new Set([...open, ...rows.map((row) => row.channel)])].filter((channel) => webhookTarget(channel) === channel).sort();
}

export function listWebhooks(): Webhook[] {
  return (db.query("SELECT * FROM webhooks WHERE disabled_at IS NULL ORDER BY channel, label").all() as Row[]).map(view);
}

const newSecret = () => randomBytes(32).toString("hex");

export function createWebhook(channel: string, label: string, createdBy: string): Webhook & { secret: string } {
  const id = `wh_${randomBytes(6).toString("hex")}`;
  const secret = newSecret();
  const now = Date.now();
  db.query("INSERT INTO webhooks (id, channel, label, secret_hash, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)").run(id, channel, label, sha256(secret), createdBy, now);
  return { id, channel, label, createdAt: now, lastUsedAt: null, secret };
}

export function rotateWebhook(id: string): string | null {
  const secret = newSecret();
  return db.query("UPDATE webhooks SET secret_hash = ? WHERE id = ? AND disabled_at IS NULL").run(sha256(secret), id).changes ? secret : null;
}

export function deleteWebhook(id: string): boolean {
  return db.query("DELETE FROM webhooks WHERE id = ?").run(id).changes > 0;
}

// The row for this id and secret, or null. A missing id still runs one compare, and the compare is
// constant time, so a caller cannot tell a wrong id from a wrong secret.
export function verifyWebhook(id: string, secret: string): Webhook | null {
  const row = db.query("SELECT * FROM webhooks WHERE id = ? AND disabled_at IS NULL").get(id) as Row | null;
  const expected = Buffer.from(row?.secret_hash || sha256(randomBytes(16).toString("hex")), "hex");
  const given = Buffer.from(sha256(secret), "hex");
  return timingSafeEqual(given, expected) && row ? view(row) : null;
}

export function markUsed(id: string, now = Date.now()): void {
  db.query("UPDATE webhooks SET last_used_at = ? WHERE id = ?").run(now, id);
}

type Raw = Record<string, any>;
const str = (value: unknown) => (typeof value === "string" ? value.trim() : "");
const isObject = (value: unknown): value is Raw => !!value && typeof value === "object" && !Array.isArray(value);

// Slack Block Kit: the plain text of header, section (text and fields) and context blocks.
function blocksText(blocks: unknown): string {
  if (!Array.isArray(blocks)) return "";
  const lines: string[] = [];
  for (const block of blocks) {
    if (!isObject(block)) continue;
    if (isObject(block.text)) lines.push(str(block.text.text));
    if (Array.isArray(block.fields)) for (const field of block.fields) if (isObject(field)) lines.push(str(field.text));
    if (block.type === "context" && Array.isArray(block.elements)) for (const item of block.elements) if (isObject(item)) lines.push(str(item.text));
  }
  return lines.filter(Boolean).join("\n");
}

function attachmentsText(attachments: unknown): string {
  if (!Array.isArray(attachments)) return "";
  return attachments.filter(isObject).map((item) => {
    const title = str(item.title);
    const body = [str(item.pretext), title ? `**${title}**` : "", str(item.text)].filter(Boolean);
    return (body.length ? body : [str(item.fallback)]).filter(Boolean).join("\n");
  }).filter(Boolean).join("\n");
}

function embedsText(embeds: unknown): string {
  if (!Array.isArray(embeds)) return "";
  return embeds.filter(isObject).map((embed) => {
    const title = str(embed.title);
    return [title ? `**${title}**` : "", str(embed.description), str(embed.url)].filter(Boolean).join(" — ");
  }).filter(Boolean).join("\n");
}

// The message text of one delivery: plain text, Slirc/Slack JSON or Discord JSON. Empty when the
// payload carries nothing to show; null when it is not text or JSON at all.
export function payloadText(body: string, contentType = ""): string | null {
  const type = contentType.split(";", 1)[0].trim().toLowerCase();
  if (type === "text/plain") return cleanText(body);
  let data: unknown;
  try { data = JSON.parse(body); } catch { return null; }
  if (typeof data === "string") return cleanText(data);
  if (!isObject(data)) return null;
  const discord = [str(data.content), embedsText(data.embeds)];
  const slack = [str(data.text) || blocksText(data.blocks), attachmentsText(data.attachments)];
  return cleanText([...slack, ...discord].filter(Boolean).join("\n"));
}

// No control characters but newlines (so nothing can start a second IRC command), at most one
// blank line in a row, no blank edges.
export function cleanText(text: string): string {
  return text.replace(/\r\n?/g, "\n").replace(/\t/g, " ").replace(/[\x00-\x09\x0b-\x1f\x7f]/g, "")
    .replace(/[ \xa0]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

const encoder = new TextEncoder();

// Fits Ergo's multiline limit: whole characters only, and an ellipsis when anything was cut.
export function truncateMessage(text: string, maxBytes = MAX_MESSAGE_BYTES, maxLines = MAX_MESSAGE_LINES): string {
  let lines = text.split("\n");
  let cut = false;
  if (lines.length > maxLines) { lines = lines.slice(0, maxLines); cut = true; }
  let out = lines.join("\n");
  if (encoder.encode(out).length > maxBytes) {
    let kept = "";
    let bytes = 0;
    for (const char of out) {
      const size = encoder.encode(char).length;
      if (bytes + size > maxBytes - 3) break;
      kept += char;
      bytes += size;
    }
    out = kept;
    cut = true;
  }
  return cut ? `${out.trimEnd()}…` : out;
}

export function webhookMessage(label: string, text: string): string {
  return truncateMessage(`**${label}:** ${text}`);
}
