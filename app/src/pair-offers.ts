import { createHash, randomBytes } from "node:crypto";
import { db } from "./db.ts";
import { accountByNick } from "./accounts.ts";

export const OFFER_LIFETIME_MS = 60_000;

const USED_RETENTION_MS = 10 * 60_000;
const TOKEN_SHAPE = /^[A-Za-z0-9_-]{43}$/;

export type Offer = { id: string; token: string; expiresAt: number };
export type Redeemed = { id: string; nick: string; sessionHash: string };

const hash = (value: string) => createHash("sha256").update(value).digest("hex");

function eligible(nick: string): boolean {
  const account = accountByNick(nick);
  return account?.kind === "human" && !!account.verifiedAt;
}

export function sweepOffers(now = Date.now()): void {
  db.query("DELETE FROM pair_offers WHERE (status = 'pending' AND expires_at <= ?) OR (status = 'used' AND expires_at <= ?)")
    .run(now, now - USED_RETENTION_MS);
}

export function mintOffer(nick: string, sessionHash: string, now = Date.now()): Offer {
  sweepOffers(now);
  const token = randomBytes(32).toString("base64url");
  const id = randomBytes(12).toString("base64url");
  const expiresAt = now + OFFER_LIFETIME_MS;
  db.transaction(() => {
    db.query("DELETE FROM pair_offers WHERE session_hash = ? AND status = 'pending'").run(sessionHash);
    db.query("INSERT INTO pair_offers (token_hash, id, nick, session_hash, status, expires_at, created_at) VALUES (?, ?, ?, ?, 'pending', ?, ?)")
      .run(hash(token), id, nick, sessionHash, expiresAt, now);
  })();
  return { id, token, expiresAt };
}

export function cancelOffers(sessionHash: string): void {
  db.query("DELETE FROM pair_offers WHERE session_hash = ? AND status = 'pending'").run(sessionHash);
}

export function redeemOffer(
  token: unknown,
  device: { browser: string; os: string },
  startSession: (nick: string) => string,
  now = Date.now(),
): Redeemed | null {
  if (typeof token !== "string" || !TOKEN_SHAPE.test(token)) return null;
  const tokenHash = hash(token);
  return db.transaction(() => {
    const row = db.query("SELECT id, nick, session_hash FROM pair_offers WHERE token_hash = ? AND status = 'pending' AND expires_at > ?")
      .get(tokenHash, now) as { id: string; nick: string; session_hash: string } | null;
    if (!row) return null;
    const minter = db.query("SELECT 1 FROM sessions WHERE token_hash = ? AND nick = ? COLLATE NOCASE").get(row.session_hash, row.nick);
    if (!minter || !eligible(row.nick)) {
      db.query("DELETE FROM pair_offers WHERE token_hash = ?").run(tokenHash);
      return null;
    }
    const spent = db.query("UPDATE pair_offers SET status = 'used', browser = ?, os = ? WHERE token_hash = ? AND status = 'pending' AND expires_at > ?")
      .run(device.browser.slice(0, 40), device.os.slice(0, 40), tokenHash, now).changes;
    if (spent !== 1) return null;
    const sessionHash = startSession(row.nick);
    db.query("UPDATE pair_offers SET redeemed_session = ? WHERE token_hash = ?").run(sessionHash, tokenHash);
    return { id: row.id, nick: row.nick, sessionHash };
  })();
}

export function redeemedSession(id: string, minterSessionHash: string): { nick: string; sessionHash: string } | null {
  sweepOffers();
  const row = db.query("SELECT nick, redeemed_session FROM pair_offers WHERE id = ? AND session_hash = ? AND status = 'used'")
    .get(id, minterSessionHash) as { nick: string; redeemed_session: string | null } | null;
  return row?.redeemed_session ? { nick: row.nick, sessionHash: row.redeemed_session } : null;
}
