import { db } from "./db.ts";
import { DAY, SECOND, UNIT, spanMs } from "../shared/duration.ts";
export { parseDuration } from "../shared/duration.ts";

try { db.exec("ALTER TABLE accounts ADD COLUMN time_zone TEXT"); } catch {}

export function validTimeZone(zone: unknown): zone is string {
  if (typeof zone !== "string" || !zone || zone.length > 64) return false;
  try { new Intl.DateTimeFormat("en", { timeZone: zone }); return true; } catch { return false; }
}

export function defaultTimeZone(): string {
  const zone = process.env.TZ;
  return validTimeZone(zone) ? zone : "UTC";
}

export function userTimeZone(nick: string): string {
  const row = db.query("SELECT time_zone FROM accounts WHERE nick = ? COLLATE NOCASE").get(nick) as { time_zone: string | null } | null;
  return validTimeZone(row?.time_zone) ? row!.time_zone! : defaultTimeZone();
}

export function setUserTimeZone(accountId: string, zone: string): boolean {
  if (!validTimeZone(zone)) return false;
  return db.query("UPDATE accounts SET time_zone = ? WHERE account_id = ?").run(zone, accountId).changes > 0;
}

function zonedParts(ms: number, zone: string): { year: number; month: number; day: number; hour: number; minute: number } {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric" })
    .formatToParts(ms).map((part) => [part.type, part.value]));
  return { year: Number(parts.year), month: Number(parts.month), day: Number(parts.day), hour: Number(parts.hour), minute: Number(parts.minute) };
}

function zonedTime(year: number, month: number, day: number, hour: number, minute: number, zone: string): number {
  const wall = Date.UTC(year, month - 1, day, hour, minute);
  let guess = wall;
  for (let i = 0; i < 2; i++) {
    const p = zonedParts(guess, zone);
    guess += wall - Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
  }
  return guess;
}

export type NewReminder = { fireAt: number; text: string };

function clock(input: string): { hours: number; minutes: number; rest: string } | null {
  const match = input.match(/^(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)?(?=\s|$)\s*(.*)$/i);
  if (!match || !(match[2] || match[3] || /^at\s/i.test(input))) return null;
  let hours = Number(match[1]);
  const minutes = match[2] ? Number(match[2]) : 0;
  const meridiem = (match[3] || "").toLowerCase();
  if (hours > 23 || minutes > 59) return null;
  if (meridiem === "pm" && hours < 12) hours += 12;
  if (meridiem === "am" && hours === 12) hours = 0;
  return { hours, minutes, rest: match[4] };
}

function relative(input: string, now: number, zone: string): NewReminder | null {
  const match = input.match(new RegExp(`^(?:in\\s+)?(\\d{1,4})\\s*(${UNIT})\\b\\s*(.*)$`, "i"));
  if (!match) return null;
  const fireAt = now + Number(match[1]) * spanMs(match[2]);
  const at = /^[dy]/i.test(match[2]) ? clock(match[3]) : null;
  if (!at) return { fireAt, text: match[3].trim() };
  const day = zonedParts(fireAt, zone);
  return { fireAt: zonedTime(day.year, day.month, day.day, at.hours, at.minutes, zone), text: at.rest.trim() };
}

function trailing(input: string, now: number): NewReminder | null {
  const match = input.match(new RegExp(`^(.+?)\\s+in\\s+(\\d{1,4})\\s*(${UNIT})\\b\\s*$`, "i"));
  if (!match) return null;
  return { fireAt: now + Number(match[2]) * spanMs(match[3]), text: match[1].trim() };
}

function absolute(input: string, now: number, zone: string): NewReminder | null {
  const match = input.match(/^(?:(today|tomorrow)\s+)?(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\s*(.*)$/i);
  if (!match) return null;
  const marked = Boolean(match[1] || match[3] || match[4]) || /^at\s/i.test(input);
  if (!marked) return null;
  let hours = Number(match[2]);
  const minutes = match[3] ? Number(match[3]) : 0;
  const meridiem = (match[4] || "").toLowerCase();
  if (hours > 23 || minutes > 59) return null;
  if (meridiem === "pm" && hours < 12) hours += 12;
  if (meridiem === "am" && hours === 12) hours = 0;
  const today = zonedParts(now, zone);
  let fireAt = zonedTime(today.year, today.month, today.day, hours, minutes, zone);
  if ((match[1] || "").toLowerCase() === "tomorrow" || fireAt <= now) fireAt = zonedTime(today.year, today.month, today.day + 1, hours, minutes, zone);
  return { fireAt, text: match[5].trim() };
}

const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
function weekday(input: string, now: number, zone: string): NewReminder | null {
  const match = input.match(/^(?:next\s+)?(sun(?:day)?|mon(?:day)?|tue(?:sday)?|wed(?:nesday)?|thu(?:rsday)?|fri(?:day)?|sat(?:urday)?)\s+(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\s*(.*)$/i);
  if (!match) return null;
  const target = WEEKDAYS.findIndex((day) => day.startsWith(match[1].slice(0, 3).toLowerCase()));
  let hours = Number(match[2]);
  const minutes = match[3] ? Number(match[3]) : 0;
  const meridiem = (match[4] || "").toLowerCase();
  if (target < 0 || hours > 23 || minutes > 59) return null;
  if (meridiem === "pm" && hours < 12) hours += 12;
  if (meridiem === "am" && hours === 12) hours = 0;
  const today = zonedParts(now, zone);
  const ahead = (target - new Date(Date.UTC(today.year, today.month - 1, today.day)).getUTCDay() + 7) % 7;
  let fireAt = zonedTime(today.year, today.month, today.day + ahead, hours, minutes, zone);
  if (fireAt <= now) fireAt = zonedTime(today.year, today.month, today.day + ahead + 7, hours, minutes, zone);
  return { fireAt, text: match[5].trim() };
}

function iso(input: string, now: number, zone: string): NewReminder | null {
  const match = input.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ t]|\s+at\s+)(\d{1,2}):(\d{2})\s*(am|pm)?\s*(.*)$/i);
  if (!match) return null;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  let hours = Number(match[4]);
  const minutes = Number(match[5]);
  const meridiem = (match[6] || "").toLowerCase();
  if (month < 1 || month > 12 || day < 1 || day > 31 || hours > 23 || minutes > 59) return null;
  if (meridiem === "pm" && hours < 12) hours += 12;
  if (meridiem === "am" && hours === 12) hours = 0;
  const fireAt = zonedTime(year, month, day, hours, minutes, zone);
  return fireAt > now ? { fireAt, text: match[7].trim() } : null;
}

export function parseReminder(input: string, now = Date.now(), zone = defaultTimeZone()): NewReminder | null {
  const text = input.trim();
  if (!text) return null;
  return relative(text, now, zone) || trailing(text, now) || iso(text, now, zone) || weekday(text, now, zone) || absolute(text, now, zone);
}

export function describeWhen(fireAt: number, now = Date.now()): string {
  const seconds = Math.max(1, Math.round((fireAt - now) / SECOND));
  if (seconds < 60) return `in ${seconds} ${seconds === 1 ? "second" : "seconds"}`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `in ${minutes} ${minutes === 1 ? "minute" : "minutes"}`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `in ${hours} ${hours === 1 ? "hour" : "hours"}`;
  const days = Math.round(hours / 24);
  if (days >= 365) return `in ${Math.round(days / 365)} ${Math.round(days / 365) === 1 ? "year" : "years"}`;
  return `in ${days} ${days === 1 ? "day" : "days"}`;
}

function dayAndClock(fireAt: number, zone: string, now: number) {
  const at = zonedParts(fireAt, zone);
  const today = zonedParts(now, zone);
  const days = Math.round((Date.UTC(at.year, at.month - 1, at.day) - Date.UTC(today.year, today.month - 1, today.day)) / DAY);
  const clock = `${at.hour}:${String(at.minute).padStart(2, "0")}`;
  const date = days < 2 ? "" : new Date(fireAt).toLocaleDateString("en-GB", days < 7
    ? { timeZone: zone, weekday: "long" }
    : { timeZone: zone, day: "numeric", month: "short", ...(at.year === today.year ? {} : { year: "numeric" }) });
  return { days, clock, date };
}

export function describeListWhen(fireAt: number, zone = defaultTimeZone(), now = Date.now()): string {
  const { days, clock, date } = dayAndClock(fireAt, zone, now);
  if (fireAt <= now) return `Due at ${clock}`;
  const when = describeWhen(fireAt, now);
  if (days === 0) return `${when[0].toUpperCase()}${when.slice(1)}, ${clock}`;
  if (days === 1) return `Tomorrow at ${clock}`;
  return `${date} at ${clock}`;
}

const SOON_MS = 12 * 60 * 60_000;

export function describeSetWhen(fireAt: number, zone = defaultTimeZone(), now = Date.now()): string {
  const { days, clock, date } = dayAndClock(fireAt, zone, now);
  if (days <= 0) return `at ${clock} (${describeWhen(fireAt, now)})`;

  if (days === 1) return fireAt - now < SOON_MS ? `tomorrow at ${clock} (${describeWhen(fireAt, now)})` : `tomorrow at ${clock}`;
  return `${date} at ${clock}`;
}

export type ReminderState = "pending" | "sending" | "uncertain" | "delivered" | "cancelled";

export type Row = {
  id: number; nick: string; channel: string; fire_at: number; text: string;
  state: ReminderState; cid: string | null; target: string | null; body: string | null;
  attempt_at: number | null; delivered_at: number | null; msgid: string | null; server_time: string | null;
  ergo_started: string | null; attempt_conn: string | null; resent_at: number | null;
};

const COLUMNS = "id, nick, channel, fire_at, text, state, cid, target, body, attempt_at, delivered_at, msgid, server_time, ergo_started, attempt_conn, resent_at";

export function addReminder(nick: string, channel: string, fireAt: number, text: string): number {
  const result = db.query("INSERT INTO reminders (nick, channel, fire_at, text, created_at) VALUES (?, ?, ?, ?, ?)")
    .run(nick, channel, fireAt, text, Date.now());
  return Number(result.lastInsertRowid);
}

export function pendingReminders(nick: string): Row[] {
  return db.query(`SELECT ${COLUMNS} FROM reminders WHERE nick = ? COLLATE NOCASE AND delivered_at IS NULL AND state <> 'cancelled' ORDER BY fire_at`).all(nick) as Row[];
}

export function dueReminders(now = Date.now()): Row[] {
  return db.query(`SELECT ${COLUMNS} FROM reminders WHERE state = 'pending' AND delivered_at IS NULL AND fire_at <= ? ORDER BY fire_at`).all(now) as Row[];
}

export function unresolvedReminders(): Row[] {
  return db.query(`SELECT ${COLUMNS} FROM reminders WHERE state IN ('sending','uncertain') AND delivered_at IS NULL ORDER BY fire_at`).all() as Row[];
}

export function reminderByCid(cid: string): Row | null {
  return db.query(`SELECT ${COLUMNS} FROM reminders WHERE cid = ?`).get(cid) as Row | null;
}

export function claimReminder(id: number, cid: string, target: string, body: string, ergoStarted: string | null = null, conn: string | null = null): boolean {
  const result = db.query(`UPDATE reminders SET state='sending', cid=?, target=?, body=?, attempt_at=?, ergo_started=?, attempt_conn=?
    WHERE id=? AND state='pending' AND delivered_at IS NULL`).run(cid, target, body, Date.now(), ergoStarted, conn, id);
  return result.changes > 0;
}

export function claimAutoResend(id: number, ergoStarted: string, conn: string): boolean {
  const now = Date.now();
  return db.query(`UPDATE reminders SET state='sending', attempt_at=?, ergo_started=?, attempt_conn=?, resent_at=?
    WHERE id=? AND state='uncertain' AND resent_at IS NULL AND delivered_at IS NULL`).run(now, ergoStarted, conn, now, id).changes > 0;
}

export function retryReminder(nick: string, id: number): boolean {
  return db.query(`UPDATE reminders SET state='pending', cid=NULL, target=NULL, body=NULL, attempt_at=NULL, ergo_started=NULL, attempt_conn=NULL, resent_at=NULL
    WHERE id=? AND nick=? COLLATE NOCASE AND state='uncertain' AND delivered_at IS NULL`).run(id, nick).changes > 0;
}

export function releaseReminder(id: number): void {
  db.query("UPDATE reminders SET state='pending', cid=NULL, target=NULL, body=NULL, attempt_at=NULL WHERE id=? AND state='sending'").run(id);
}

export function markSendingUncertain(): number {
  return db.query("UPDATE reminders SET state='uncertain' WHERE state='sending'").run().changes;
}

export function markStaleSendingUncertain(cutoff: number): number {
  return db.query("UPDATE reminders SET state='uncertain' WHERE state='sending' AND attempt_at IS NOT NULL AND attempt_at <= ?").run(cutoff).changes;
}

export function settleReminder(id: number, msgid: string, serverTime: string): boolean {
  const now = Date.now();
  const result = db.query(`UPDATE reminders SET state='delivered', delivered_at=?, msgid=?, server_time=?, acked_at=?
    WHERE id=? AND delivered_at IS NULL AND state IN ('sending','uncertain','cancelled')`).run(now, msgid, serverTime, now, id);
  return result.changes > 0;
}

export function cancelReminder(nick: string, id: number): boolean {
  const row = db.query("SELECT state FROM reminders WHERE id = ? AND nick = ? COLLATE NOCASE AND delivered_at IS NULL").get(id, nick) as { state: ReminderState } | null;
  if (!row || row.state === "cancelled") return false;
  if (row.state === "pending") {

    db.query("DELETE FROM reminders WHERE id = ?").run(id);
  } else {

    db.query("UPDATE reminders SET state='cancelled' WHERE id = ? AND state IN ('sending','uncertain')").run(id);
  }
  return true;
}

export function reminderAckMatches(row: Row, message: { command: string; params: string[]; tags: Record<string, string>; prefix?: string }, helper: string): boolean {
  if (message.command !== "PRIVMSG") return false;
  if (!row.cid || (message.tags["+slirc/cid"] || "") !== row.cid) return false;
  if ((message.params[0] || "").toLowerCase() !== (row.target || "").toLowerCase()) return false;
  if ((message.params[1] || "") !== row.body) return false;
  const account = (message.tags.account || "").toLowerCase();
  if (!account || account !== helper.toLowerCase()) return false;
  const nick = (message.prefix?.split("!", 1)[0] || "").toLowerCase();
  return nick === helper.toLowerCase();
}
