// Discord history import: one channel's DiscordChatExporter JSON in, the rows Ergo would have
// written out. Discord's own export is the only source — no bot, no OAuth token, no Discord call.
//
// This file reads untrusted JSON and nothing else: no database, no network, no upload downloads.
// The /api/admin/discord-import routes report on it and stage it for the history step; the rows
// are written to Ergo's history database only while Ergo is stopped (applyDiscord below, run by
// scripts/import-discord.ts). Ergo takes no past-dated messages over IRC, so that split is not a
// choice.
//
// What is kept: text (newlines stay newlines, as a multiline row), the original time and message
// id, the author as a nick (Discord has no IRC accounts to bring), `+reply` where the target is in
// the same export, and attachment URLs as links on their own lines. Files are not downloaded.
// What is not: reactions, embeds, pins, edits and deletions — DiscordChatExporter's JSON does not
// carry them, so history here is the messages as they last read.

import { mkdir } from "node:fs/promises";
import { existsSync, mkdirSync, readFileSync, renameSync } from "node:fs";
import { randomBytes } from "node:crypto";
import type { Database } from "bun:sqlite";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { historyItem, nanotimeOf, openHistoryDb, type HistoryItem } from "./group-import-history.ts";
import { MSGID } from "./group-import-plan.ts";

export const MAX_EXPORT_BYTES = 32 * 1024 * 1024;
export const MAX_MESSAGES = 200_000;
export const STAGED_FORMAT = "slirc-discord-import";
export const STAGED_VERSION = 1;

const CHANNEL = /^#[a-z][a-z0-9_-]{1,31}$/;
const NICK = /^[^\s!@,*?#:\x00-\x1f\x7f]{1,64}$/;
const TIME = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d{1,9}))?(Z|[+-]\d\d:\d\d)$/;
const CONTROL = /[\x00-\x08\x0b-\x1f\x7f]/g;
const MENTION = /<@!?(\d{1,32})>|<a?:([A-Za-z0-9_]{1,64}):\d{1,32}>/g;
const MAX_TEXT = 8_000;
const MAX_ATTACHMENTS = 10;
const MAX_URL = 500;

export type DiscordMessage = { id: string; time: string; nick: string; text: string; replyTo?: string };

export type DiscordDoctor = {
  /** False when nothing can be imported at all. Warnings never make an export unusable. */
  ok: boolean;
  /** The destination channel, such as #general. */
  channel: string;
  /** The channel name in the export, such as "general". */
  source: string;
  messages: number;
  skipped: number;
  authors: number;
  /** ISO 8601 of the first and last message, "" when nothing was read. */
  firstAt: string;
  lastAt: string;
  replies: number;
  unmatchedReplies: number;
  attachments: number;
  errors: string[];
  warnings: string[];
};

export type ParsedExport = { doctor: DiscordDoctor; channel: string; messages: DiscordMessage[] };
export type StagedImport = { file: string; channel: string; messages: DiscordMessage[] };
export type ApplyReport = { channel: string; written: number; present: number };

// A Discord channel name as a channel here. Anything that is not a letter, number, dash or
// underscore becomes a dash, so "#General 🎉" lands on #general and a name with no usable
// characters is refused rather than guessed at.
export function targetChannel(name: unknown): string {
  const short = typeof name === "string"
    ? name.trim().replace(/^#+/, "").toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 32)
    : "";
  const channel = `#${short}`;
  return CHANNEL.test(channel) ? channel : "";
}

// "2021-08-22T20:11:16.219+00:00" (what DiscordChatExporter writes) and "...Z" both become the
// Z form the history writer expects. A timestamp it cannot read is refused, never guessed at now.
export function discordTime(value: unknown): string {
  const match = typeof value === "string" ? TIME.exec(value) : null;
  if (!match) return "";
  const [, base, fraction = "", zone] = match as unknown as [string, string, string, string];
  if (zone === "Z") return `${base}${fraction ? `.${fraction}` : ""}Z`;
  const offset = (zone[0] === "-" ? -1 : 1) * (Number(zone.slice(1, 3)) * 60 + Number(zone.slice(4, 6)));
  const milliseconds = Date.parse(`${base}${fraction ? `.${fraction}` : ""}Z`) - offset * 60_000;
  return Number.isFinite(milliseconds) ? new Date(milliseconds).toISOString().replace(".000Z", "Z") : "";
}

// Discord allows names IRC does not: spaces, punctuation, emoji. Spaces become dashes and what IRC
// forbids is dropped; a name with nothing left is refused so the caller can skip the message.
export function discordNick(raw: unknown): string {
  const name = typeof raw === "string" ? raw.normalize("NFC").replace(CONTROL, "").trim() : "";
  const safe = name.replace(/\s+/g, "-").replace(/[!@,*?#:]/g, "").slice(0, 64);
  return NICK.test(safe) ? safe : "";
}

function attachmentUrl(value: unknown): string {
  if (typeof value !== "string" || value.length > MAX_URL || /[\s\x00-\x1f\x7f]/.test(value)) return "";
  try { return new URL(value).protocol === "https:" ? value : ""; } catch { return ""; }
}

const clean = (value: string) => value.replace(CONTROL, "").replace(/\r\n?/g, "\n").toWellFormed();

// Discord writes mentions as ids: <@123>, <@!123>, <:name:123>. The export names its authors, so
// a mention of someone who spoke in this channel becomes their nick; anything else stays readable.
function mentions(text: string, names: Map<string, string>): string {
  return text.replace(MENTION, (whole, id: string | undefined, emoji: string | undefined) =>
    id ? `@${names.get(id) ?? "user"}` : `:${emoji}:`);
}

// One raw message as the row this import keeps, or null with the reason it is left out.
function readMessage(raw: unknown, names: Map<string, string>): { message: DiscordMessage; attachments: number } | { reason: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { reason: "no message in it" };
  const item = raw as Record<string, any>;
  const id = typeof item.id === "string" && MSGID.test(item.id) ? item.id : "";
  if (!id) return { reason: "no message id" };
  const time = discordTime(item.timestamp);
  if (!time || nanotimeOf(time) === null) return { reason: "a timestamp Slirc cannot read" };
  const nick = discordNick(item.author?.name);
  if (!nick) return { reason: "no author name" };
  const content = clean(typeof item.content === "string" ? item.content : "").trim();
  const links: string[] = [];
  let attachments = 0;
  if (Array.isArray(item.attachments)) {
    for (const file of item.attachments.slice(0, MAX_ATTACHMENTS)) {
      const url = attachmentUrl(file?.url);
      if (!url || links.includes(url)) continue;
      attachments += 1;
      if (!content.includes(url)) links.push(url);
    }
  }
  const text = [content ? mentions(content, names) : "", ...links].filter(Boolean).join("\n").slice(0, MAX_TEXT).trim();
  if (!text) return { reason: attachments ? "only attachments with unusable links" : "no text" };
  // Ergo stores a message with newlines as a multiline row, and one has at most 512 lines.
  if (text.split("\n").length > 512) return { reason: "more than 512 lines" };
  const replyTo = typeof item.reference?.messageId === "string" && MSGID.test(item.reference.messageId) ? item.reference.messageId as string : "";
  return { message: { id, time, nick, text, ...(replyTo ? { replyTo } : {}) }, attachments };
}

// A message read back from a staged file is checked by the same rules: a staged file is on disk,
// and disk is not a trust boundary.
function stagedMessage(raw: unknown): DiscordMessage | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const item = raw as Record<string, any>;
  const id = typeof item.id === "string" && MSGID.test(item.id) ? item.id : "";
  const time = discordTime(item.time);
  const nick = discordNick(item.nick);
  const text = typeof item.text === "string" ? clean(item.text).slice(0, MAX_TEXT).trim() : "";
  const replyTo = typeof item.replyTo === "string" && MSGID.test(item.replyTo) ? item.replyTo : "";
  return id && time && nick && text ? { id, time, nick, text, ...(replyTo ? { replyTo } : {}) } : null;
}

export function parseDiscordExport(input: string, options: { channel?: string } = {}): ParsedExport {
  const doctor: DiscordDoctor = {
    ok: true, channel: "", source: "", messages: 0, skipped: 0, authors: 0, firstAt: "", lastAt: "",
    replies: 0, unmatchedReplies: 0, attachments: 0, errors: [], warnings: [],
  };
  const refuse = (error: string): ParsedExport => {
    doctor.ok = false;
    doctor.errors.push(error);
    return { doctor, channel: doctor.channel, messages: [] };
  };

  let data: any;
  // DiscordChatExporter writes UTF-8, and an editor may have saved a BOM in front of the JSON.
  try { data = JSON.parse(input.replace(/^\uFEFF/, "")); } catch { return refuse("This file is not JSON. Export the channel from DiscordChatExporter as JSON."); }
  if (!data || typeof data !== "object" || Array.isArray(data)) return refuse("This file is not a DiscordChatExporter export.");
  const raw = Array.isArray(data.messages) ? data.messages as unknown[] : null;
  if (!raw) return refuse("This file has no messages list, so it is not a DiscordChatExporter export.");
  if (raw.length > MAX_MESSAGES) return refuse(`This export holds more than ${MAX_MESSAGES} messages. Split it into smaller exports.`);
  if (!raw.length) return refuse("This export holds no messages.");

  doctor.source = typeof data.channel?.name === "string" ? data.channel.name.slice(0, 100) : "";
  doctor.channel = targetChannel(options.channel || doctor.source);
  if (!doctor.channel) {
    return refuse(options.channel
      ? `${JSON.stringify(options.channel).slice(0, 40)} is not a channel name here. Use something like #general.`
      : `The export's channel name ${JSON.stringify(doctor.source).slice(0, 40)} cannot be a channel here. Pass a channel name, such as --channel '#general'.`);
  }

  // Who is who, before any text: a mention of an id becomes that person's nick.
  const names = new Map<string, string>();
  const renamed: string[] = [];
  for (const item of raw) {
    const message = (item && typeof item === "object" ? item : {}) as Record<string, any>;
    const nick = discordNick(message.author?.name);
    if (typeof message.author?.id === "string" && nick) names.set(message.author.id, nick);
    const changed = typeof message.author?.name === "string" && nick && nick !== message.author.name ? `${message.author.name} → ${nick}` : "";
    if (changed && renamed.length < 3 && !renamed.includes(changed)) renamed.push(changed);
  }

  const skipped = new Map<string, number>();
  const leave = (reason: string) => { doctor.skipped += 1; skipped.set(reason, (skipped.get(reason) ?? 0) + 1); };
  const seen = new Set<string>();
  const authors = new Set<string>();
  const messages: DiscordMessage[] = [];
  for (const item of raw) {
    const read = readMessage(item, names);
    if ("reason" in read) { leave(read.reason); continue; }
    const message = read.message;
    if (seen.has(message.id)) { leave("a repeated message id"); continue; }
    seen.add(message.id);
    doctor.attachments += read.attachments;
    authors.add(message.nick);
    messages.push(message);
  }
  // Oldest first, and equal times keep the file's order. Compared as instants, not as strings:
  // "10:01:00Z" comes before "10:01:00.250Z", and the strings put ".250" first.
  const order = new Map(messages.map((message) => [message, nanotimeOf(message.time) ?? 0n]));
  messages.sort((a, b) => {
    const left = order.get(a)!;
    const right = order.get(b)!;
    return left < right ? -1 : left > right ? 1 : 0;
  });
  if (!messages.length) return refuse("Nothing in this export can be imported.");
  // A reply to a message this import does not write would point at nothing, so it comes in plain.
  const kept = new Set(messages.map((message) => message.id));
  for (const message of messages) {
    if (message.replyTo && !kept.has(message.replyTo)) { doctor.unmatchedReplies += 1; message.replyTo = undefined; }
    if (message.replyTo) doctor.replies += 1;
  }

  doctor.messages = messages.length;
  doctor.authors = authors.size;
  doctor.firstAt = messages[0]!.time;
  doctor.lastAt = messages.at(-1)!.time;
  if (doctor.skipped) {
    doctor.warnings.push(`${doctor.skipped} of ${raw.length} messages were left out: ${[...skipped].map(([reason, count]) => `${count} with ${reason}`).join(", ")}.`);
  }
  if (renamed.length) doctor.warnings.push(`Discord names that are not valid IRC nicks were changed, for example ${renamed.join(", ")}.`);
  if (doctor.unmatchedReplies) doctor.warnings.push(`${doctor.unmatchedReplies} replies point at messages that are not in this export; they come in as ordinary messages.`);
  if (doctor.attachments) doctor.warnings.push("Attachment links point at Discord and may expire. The files are not downloaded.");
  return { doctor, channel: doctor.channel, messages };
}

// One import's messages as the rows Ergo would have written for them. `taken` says whether a
// nanotime is already used in this channel, so two messages of one second move apart instead of
// colliding — but only for the messages passed at once: writeSource builds one message at a time
// so `taken` also sees the rows it has already inserted. A message with a newline becomes a
// multiline row, which is how Ergo stores one.
export function discordRows(messages: DiscordMessage[], taken: (nanotime: bigint) => boolean): HistoryItem[] {
  const rows: HistoryItem[] = [];
  for (const message of messages) {
    const lines = message.text.split("\n");
    const parts = lines.length > 1 ? lines.map((line) => ({ Message: line, Concat: false })) : null;
    const tags = message.replyTo ? { "+reply": message.replyTo } : {};
    const opener = { msgid: message.id, time: message.time, nick: message.nick, account: "*", command: "PRIVMSG", tags, text: parts ? "" : message.text };
    const row = historyItem({ opener, parts }, taken);
    if (row) rows.push(row);
  }
  return rows;
}

// The queue, beside the app database so it is on the volume the app container already has:
//   staged/  checked imports waiting for the history step, including ones the admin page staged
//   done/    applied, kept as the record of what went in (they hold Discord text; an admin clears them)
//   failed/  refused on the way in, left exactly as they were so the reason can be read
// SLIRC_IMPORT_DIR overrides the root (tests do).
export function importRoot(): string {
  if (process.env.SLIRC_IMPORT_DIR) return process.env.SLIRC_IMPORT_DIR;
  const dbPath = process.env.DB_PATH || "/data/chat.sqlite";
  return dbPath === ":memory:" ? join(tmpdir(), "slirc-discord-import") : join(dirname(dbPath), "discord-import");
}
export const stagedDir = () => join(importRoot(), "staged");
export const doneDir = () => join(importRoot(), "done");
export const failedDir = () => join(importRoot(), "failed");

// Write one checked import for the offline step. Nothing in it is trusted again on the way in.
export async function stageDiscord(channel: string, messages: DiscordMessage[]): Promise<string> {
  const dir = stagedDir();
  await mkdir(dir, { recursive: true });
  const file = join(dir, `${channel.slice(1)}-${randomBytes(4).toString("hex")}.json`);
  await Bun.write(file, JSON.stringify({ format: STAGED_FORMAT, version: STAGED_VERSION, channel, savedAt: new Date().toISOString(), messages }));
  return file;
}

function readStagedFile(file: string, name: string): StagedImport {
  let record: any;
  try { record = JSON.parse(readFileSync(file, "utf8")); } catch { throw new Error(`${name} is not readable JSON.`); }
  if (record?.format !== STAGED_FORMAT || record.version !== STAGED_VERSION) throw new Error(`${name} is not a staged Slirc Discord import.`);
  const channel = targetChannel(record.channel);
  const messages = Array.isArray(record.messages) ? (record.messages as unknown[]).map(stagedMessage).filter((item): item is DiscordMessage => !!item) : [];
  if (!channel || !messages.length) throw new Error(`${name} holds no importable messages.`);
  return { file, channel, messages };
}

function stagedFiles(dir: string): string[] {
  return existsSync(dir) ? [...new Bun.Glob("*.json").scanSync({ cwd: dir })].sort() : [];
}

export function readStaged(dir = stagedDir()): StagedImport[] {
  return stagedFiles(dir).map((name) => readStagedFile(join(dir, name), name));
}

// The offline half: Ergo's history database, written only while Ergo is stopped. Running it twice
// writes nothing new, because a message id already in the database is skipped.
// One import's messages into history, in one transaction: a failure leaves that channel as it was.
function writeSource(database: Database, source: StagedImport): ApplyReport {
  const known = database.query("SELECT 1 FROM history WHERE msgid = ? LIMIT 1");
  const usedAt = database.query("SELECT 1 FROM sequence WHERE target = ? AND nanotime = ? LIMIT 1");
  const addItem = database.query("INSERT INTO history (data, msgid) VALUES (?, ?)");
  const addSequence = database.query("INSERT INTO sequence (history_id, target, nanotime) VALUES (?, ?, ?)");
  const report: ApplyReport = { channel: source.channel, written: 0, present: 0 };
  database.exec("BEGIN IMMEDIATE");
  try {
    // One row at a time, so `usedAt` sees the row just inserted and two messages of the same
    // instant get two nanotimes instead of one each (the group importer does this too).
    for (const message of source.messages) {
      if (known.get(message.id)) { report.present += 1; continue; }
      const [row] = discordRows([message], (nanotime) => !!usedAt.get(source.channel, nanotime));
      if (!row) continue;
      const { lastInsertRowid } = addItem.run(Buffer.from(row.data, "utf8"), row.msgid);
      addSequence.run(lastInsertRowid, source.channel, row.nanotime);
      report.written += 1;
    }
    database.exec("COMMIT");
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
  return report;
}

export function applyDiscord(options: { historyDb: string; ergoStopped: boolean; sources: StagedImport[] }): ApplyReport[] {
  if (!options.ergoStopped) throw new Error("History is written only while Ergo is stopped. Stop Ergo, then run this with --ergo-stopped.");
  if (!options.sources.length) throw new Error(`Nothing is staged in ${stagedDir()}. Check an export first.`);
  const database = openHistoryDb(options.historyDb);
  try { return options.sources.map((source) => writeSource(database, source)); } finally { database.close(); }
}

export const DRAIN_PASSES = 10;
export type DrainReport = { applied: ApplyReport[]; failed: { file: string; error: string }[]; remaining: number };

// Apply everything staged, one file at a time, moving each file to done/ as it goes in and to
// failed/ when it cannot be read. A file that arrives while this runs is picked up in the next
// pass, so uploads that land during an Ergo outage join it instead of waiting for another one.
// The caller keeps Ergo stopped for the whole call. `afterPass` exists so a test can stage a file
// between passes; nothing else uses it.
export function drainStaged(options: { historyDb: string; ergoStopped: boolean; dir?: string; done?: string; failed?: string; afterPass?: () => void }): DrainReport {
  if (!options.ergoStopped) throw new Error("History is written only while Ergo is stopped. Stop Ergo, then run this with --ergo-stopped.");
  const dir = options.dir ?? stagedDir();
  const done = options.done ?? doneDir();
  const failed = options.failed ?? failedDir();
  mkdirSync(done, { recursive: true });
  mkdirSync(failed, { recursive: true });
  const database = openHistoryDb(options.historyDb);
  const report: DrainReport = { applied: [], failed: [], remaining: 0 };
  try {
    for (let pass = 0; pass < DRAIN_PASSES; pass++) {
      const files = stagedFiles(dir);
      if (!files.length) break;
      for (const name of files) {
        const file = join(dir, name);
        let source: StagedImport;
        try { source = readStagedFile(file, name); } catch (error) {
          renameSync(file, join(failed, name));
          report.failed.push({ file: name, error: error instanceof Error ? error.message : String(error) });
          continue;
        }
        report.applied.push(writeSource(database, source));
        renameSync(file, join(done, name));
      }
      options.afterPass?.();
    }
    report.remaining = stagedFiles(dir).length;
  } finally {
    database.close();
  }
  return report;
}
