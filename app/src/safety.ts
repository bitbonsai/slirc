import { db } from "./db.ts";

// Block and report, the tools Apple asks a chat app to give the person being harassed. A block
// is per account and only changes what the blocker sees and who can open a DM with them; IRC
// history stays as it is. Rows key on the immutable account ID, so a rename keeps the block.
db.exec(`CREATE TABLE IF NOT EXISTS blocks (
  blocker_id TEXT NOT NULL,
  blocked_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (blocker_id, blocked_id)
)`);

// One row per report. The excerpt is the text as the reporter saw it, capped, so an admin can act
// even after the message is deleted.
db.exec(`CREATE TABLE IF NOT EXISTS reports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  reporter_id TEXT NOT NULL,
  reported_id TEXT NOT NULL,
  msgid TEXT,
  channel TEXT,
  excerpt TEXT,
  reason TEXT,
  created_at INTEGER NOT NULL
)`);

// True when blocker has blocked blocked. Both are nicks; the lookup goes through account IDs.
export function hasBlocked(blocker: string, blocked: string): boolean {
  return !!db.query(`SELECT 1 FROM blocks b
    JOIN accounts x ON x.account_id = b.blocker_id
    JOIN accounts y ON y.account_id = b.blocked_id
    WHERE x.nick = ? COLLATE NOCASE AND y.nick = ? COLLATE NOCASE`).get(blocker, blocked);
}

export const eitherBlocked = (a: string, b: string) => hasBlocked(a, b) || hasBlocked(b, a);

export function blockedNicks(blocker: string): string[] {
  return (db.query(`SELECT y.nick FROM blocks b
    JOIN accounts x ON x.account_id = b.blocker_id
    JOIN accounts y ON y.account_id = b.blocked_id
    WHERE x.nick = ? COLLATE NOCASE ORDER BY y.nick`).all(blocker) as { nick: string }[]).map((row) => row.nick);
}

export function setBlocked(blockerId: string, blockedId: string, blocked: boolean): void {
  if (blocked) db.query("INSERT INTO blocks (blocker_id, blocked_id, created_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING").run(blockerId, blockedId, Date.now());
  else db.query("DELETE FROM blocks WHERE blocker_id = ? AND blocked_id = ?").run(blockerId, blockedId);
}

export function recordReport(report: { reporterId: string; reportedId: string; msgid: string | null; channel: string | null; excerpt: string | null; reason: string | null }): number {
  const row = db.query(`INSERT INTO reports (reporter_id, reported_id, msgid, channel, excerpt, reason, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id`).get(report.reporterId, report.reportedId, report.msgid, report.channel, report.excerpt, report.reason, Date.now()) as { id: number };
  return row.id;
}
