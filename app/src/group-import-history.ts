import { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { ZipReader } from "./zip-reader.ts";
import { MAX_JSONL_BYTES, MSGID, readPlan } from "./group-import-plan.ts";

const TYPE: Record<string, number> = { PRIVMSG: 1, NOTICE: 2, TAGMSG: 8 };
const NICK = /^[^\s!@,*?#:\x00-\x1f\x7f]{1,64}$/;
const TAG_KEY = /^\+[A-Za-z0-9./_-]{1,128}$/;
const IMPORT_HOST = "~u@imported.invalid";
const MAX_TEXT = 16_384;
const MAX_SPLIT = 512;

type Line = { msgid?: unknown; time?: unknown; account?: unknown; nick?: unknown; command?: unknown; batch?: unknown; text?: unknown; tags?: unknown };
type Unit = { opener: Line; parts: { Message: string; Concat: boolean }[] | null };
export type HistoryItem = { msgid: string; nanotime: bigint; data: string };
export type ChannelReport = { channel: string; written: number; present: number; invalid: number };

const clean = (value: string) => value.replace(/[\r\n\x00]/g, " ").toWellFormed();

const GO_ESCAPED = new RegExp(`[<>&${String.fromCharCode(0x2028, 0x2029)}]`, "g");
const goJson = (value: unknown) => JSON.stringify(value).replace(GO_ESCAPED, (char) => `${String.fromCharCode(92)}u${char.charCodeAt(0).toString(16).padStart(4, "0")}`);

export function nanotimeOf(time: string): bigint | null {
  const match = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d{1,9}))?Z$/.exec(time);
  const milliseconds = match ? Date.parse(`${match[1]}Z`) : NaN;
  if (!match || Number.isNaN(milliseconds) || milliseconds < 0) return null;
  return BigInt(milliseconds) * 1_000_000n + BigInt((match[2] ?? "").padEnd(9, "0"));
}

export function goTime(nanotime: bigint): string {
  const fraction = (nanotime % 1_000_000_000n).toString().padStart(9, "0").replace(/0+$/, "");
  return `${new Date(Number(nanotime / 1_000_000n)).toISOString().slice(0, 19)}${fraction ? `.${fraction}` : ""}Z`;
}

function clientTags(tags: unknown): Record<string, string> | null {
  const kept: Record<string, string> = {};
  if (tags && typeof tags === "object") {
    for (const [key, value] of Object.entries(tags as Record<string, unknown>)) {
      if (TAG_KEY.test(key) && typeof value === "string" && value.length <= 4_096) kept[key] = value.replace(/\x00/g, "").toWellFormed();
    }
  }

  const keys = Object.keys(kept).sort();
  return keys.length && keys.length <= 32 ? Object.fromEntries(keys.map((key) => [key, kept[key]!])) : null;
}

export function historyItem(unit: Unit, taken: (nanotime: bigint) => boolean): HistoryItem | null {
  const { opener, parts } = unit;
  const command = parts ? "PRIVMSG" : String(opener.command);
  const type = TYPE[command];
  const msgid = typeof opener.msgid === "string" ? opener.msgid : "";
  const nick = typeof opener.nick === "string" ? opener.nick : "";
  let nanotime = typeof opener.time === "string" ? nanotimeOf(opener.time) : null;
  if (!type || !MSGID.test(msgid) || !NICK.test(nick) || nanotime === null) return null;
  const account = typeof opener.account === "string" && NICK.test(opener.account) ? opener.account : "*";
  const text = parts || command === "TAGMSG" ? "" : typeof opener.text === "string" ? clean(opener.text) : null;
  if (text === null || text.length > MAX_TEXT || (parts && (!parts.length || parts.length > MAX_SPLIT))) return null;
  if (command !== "TAGMSG" && !parts && !text) return null;
  const tags = clientTags(opener.tags);
  if (command === "TAGMSG" && !tags) return null;
  while (taken(nanotime)) nanotime += 1n;
  const item = {
    Type: type, Nick: `${nick}!${IMPORT_HOST}`, AccountName: account,
    Message: { Message: text, Msgid: msgid, Split: parts, Time: goTime(nanotime) },
    Tags: tags, Params: [""],
  };
  return { msgid, nanotime, data: goJson(item) };
}

export async function* exportUnits(lines: AsyncIterable<string>): AsyncGenerator<Unit | null> {
  let open: { ref: string; unit: Unit } | null = null;
  for await (const raw of lines) {
    let line: Line | null = null;
    try { const parsed = JSON.parse(raw); if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) line = parsed; } catch { }
    if (!line) { if (open) { yield open.unit; open = null; } yield null; continue; }
    const tags = (line.tags && typeof line.tags === "object" ? line.tags : {}) as Record<string, unknown>;
    if (open && line.command === "PRIVMSG" && tags.batch === open.ref && (!line.msgid || line.msgid === open.unit.opener.msgid)) {
      if (typeof line.text === "string" && line.text.length <= MAX_TEXT) open.unit.parts!.push({ Message: clean(line.text), Concat: "draft/multiline-concat" in tags });
      continue;
    }
    if (open) { yield open.unit; open = null; }
    if (line.command === "BATCH") {
      if (typeof line.batch === "string" && line.batch) open = { ref: line.batch, unit: { opener: line, parts: [] } }; else yield null;
      continue;
    }
    yield { opener: line, parts: null };
  }
  if (open) yield open.unit;
}

export function openHistoryDb(path: string): Database {
  if (!existsSync(path)) throw new Error(`${path} does not exist. Start Ergo once so it creates its history database, then stop it.`);
  const db = new Database(path, { readwrite: true, create: false });
  try {
    db.exec("PRAGMA busy_timeout = 0");

    db.exec("PRAGMA locking_mode = EXCLUSIVE");
    try { db.exec("BEGIN IMMEDIATE; COMMIT"); } catch { throw new Error("The history database is in use. Ergo must be stopped before history is imported."); }
    const meta = Object.fromEntries((db.query("SELECT key_name, value FROM metadata").all() as { key_name: string; value: string }[]).map((row) => [row.key_name, row.value]));
    if (meta["db.version"] !== "2" || meta["db.minorversion"] !== "2") {
      throw new Error(`This history database is version ${meta["db.version"]}.${meta["db.minorversion"]}. The import writes version 2.2 (Ergo v2.19).`);
    }
    const tables = new Set((db.query("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((row) => row.name));
    if (!tables.has("history") || !tables.has("sequence")) throw new Error("This is not an Ergo history database.");
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

export async function importHistory(zipPath: string, dbPath: string, options: { keepNames?: boolean; ergoStopped: boolean }): Promise<ChannelReport[]> {
  if (!options.ergoStopped) throw new Error("History is written only while Ergo is stopped. Stop Ergo, then run this with --ergo-stopped.");
  const zip = await ZipReader.open(zipPath);
  let db: Database | null = null;
  try {
    const plan = await readPlan(zip, options);
    db = openHistoryDb(dbPath);
    const known = db.query("SELECT 1 FROM history WHERE msgid = ? LIMIT 1");
    const usedAt = db.query("SELECT 1 FROM sequence WHERE target = ? AND nanotime = ? LIMIT 1");
    const addItem = db.query("INSERT INTO history (data, msgid) VALUES (?, ?)");
    const addSequence = db.query("INSERT INTO sequence (history_id, target, nanotime) VALUES (?, ?, ?)");
    const reports: ChannelReport[] = [];
    const files = plan.channels.map((channel) => ({ target: channel.target, file: channel.file }));
    for (const { target, file } of files) {
      const report: ChannelReport = { channel: target, written: 0, present: 0, invalid: 0 };

      db.exec("BEGIN IMMEDIATE");
      try {
        for await (const unit of exportUnits(zip.lines(file, MAX_JSONL_BYTES))) {
          const msgid = unit && typeof unit.opener.msgid === "string" ? unit.opener.msgid : "";
          if (unit && MSGID.test(msgid) && known.get(msgid)) { report.present += 1; continue; }
          const item = unit ? historyItem(unit, (nanotime) => !!usedAt.get(target, nanotime)) : null;
          if (!item) { report.invalid += 1; continue; }
          const { lastInsertRowid } = addItem.run(Buffer.from(item.data, "utf8"), item.msgid);
          addSequence.run(lastInsertRowid, target, item.nanotime);
          report.written += 1;
        }
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
      reports.push(report);
    }
    return reports;
  } finally {
    db?.close();
    await zip.close();
  }
}
