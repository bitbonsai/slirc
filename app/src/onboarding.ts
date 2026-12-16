import { accountByNick } from "./accounts.ts";
import { db } from "./db.ts";
import { helperSay } from "./helper-bot.ts";
import { configuredAppOrigin } from "./request-security.ts";

try { db.exec("ALTER TABLE accounts ADD COLUMN onboarded_at INTEGER"); } catch {}

const PENDING_PREFIX = "onboarding-pending:";

export function onboardingLines(nick: string): string[] {
  const origin = configuredAppOrigin();
  return [
    `Hi ${nick}, I'm help. Ask me anything about Slirc, any time.`,
    `Your first steps, plus a few things worth trying: ${new URL("/welcome", origin).href}`,
  ];
}

export function needsOnboarding(nick: string): boolean {
  const row = db.query("SELECT onboarded_at, kind FROM accounts WHERE nick = ? COLLATE NOCASE").get(nick) as { onboarded_at: number | null; kind: string } | null;
  return !!row && row.kind === "human" && !row.onboarded_at;
}

export function isDefaultReturn(next: string): boolean {
  return next === "/";
}

export function onboardingDestination(next: string, firstVerification: boolean, provisioned: boolean): string {
  if (!firstVerification || !provisioned || !isDefaultReturn(next)) return next;
  return "/dm/help";
}

export function queueOnboarding(nick: string, channel: string): void {
  const key = PENDING_PREFIX + nick.toLowerCase();
  helperSay("help", channel, onboardingLines(nick), () => db.query("DELETE FROM meta WHERE key = ?").run(key));
  db.query("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, channel.toLowerCase());
  db.query("UPDATE accounts SET onboarded_at = ? WHERE nick = ? COLLATE NOCASE").run(Date.now(), nick);
}

export function resumeOnboarding(): void {
  const rows = db.query("SELECT key, value FROM meta WHERE key LIKE ?").all(`${PENDING_PREFIX}%`) as { key: string; value: string }[];
  for (const row of rows) {
    const nick = row.key.slice(PENDING_PREFIX.length);
    if (accountByNick(nick)) helperSay("help", row.value, onboardingLines(nick), () => db.query("DELETE FROM meta WHERE key = ?").run(row.key));
    else db.query("DELETE FROM meta WHERE key = ?").run(row.key);
  }
}
