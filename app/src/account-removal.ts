import { rm } from "node:fs/promises";
import { db } from "./db.ts";
import { markRemoved, rotateIrcPassword } from "./accounts.ts";
import { openChannels } from "./rooms.ts";
import { removeAgentsOwnedBy } from "./http/agent-support.ts";
import { removeMemberFromIrc } from "./grants.ts";
import { serializeIrcDeviceChange } from "./http/irc-devices.ts";
import { listCertificates, removeCertificate } from "./irc-certificates.ts";
import { eraseAgentAsOper, unregisterAgent } from "./agent-accounts.ts";

export async function removePersonFromIrc(nick: string, accountId: string | undefined, channels: string[], reason?: string): Promise<string> {
  await removeAgentsOwnedBy(nick, accountId);
  await removeMemberFromIrc(nick, [...new Set([...openChannels, ...channels])], reason);
  return serializeIrcDeviceChange(async () => {
    const password = await rotateIrcPassword(nick);
    for (const fingerprint of await listCertificates(nick, password)) await removeCertificate(nick, password, fingerprint);
    db.query("DELETE FROM irc_devices WHERE account = ? COLLATE NOCASE").run(nick);
    db.query("DELETE FROM irc_certificates WHERE account = ? COLLATE NOCASE").run(nick);
    return password;
  });
}

export function onlyAdmin(nick: string): boolean {
  const others = db.query(`SELECT COUNT(*) AS n FROM accounts WHERE kind = 'human' AND role = 'admin' AND removed_at IS NULL
    AND verified_at IS NOT NULL AND nick <> ? COLLATE NOCASE`).get(nick) as { n: number };
  return (db.query("SELECT role FROM accounts WHERE nick = ? COLLATE NOCASE").get(nick) as { role: string } | null)?.role === "admin" && others.n === 0;
}

export async function deleteAccount(nick: string, accountId: string): Promise<void> {
  const channels = (db.query("SELECT channel FROM channel_members WHERE nick = ? COLLATE NOCASE").all(nick) as { channel: string }[]).map((row) => row.channel);
  const password = await removePersonFromIrc(nick, accountId, channels, "Account deleted");

  const operUser = process.env.ERGO_OPER_USER;
  const operPass = process.env.ERGO_OPER_PASS;
  if (operUser && operPass) await eraseAgentAsOper(nick, operUser, operPass);
  else await unregisterAgent(nick, password);
  const avatar = db.query("SELECT avatar_path FROM profiles WHERE account = ? COLLATE NOCASE").get(nick) as { avatar_path: string | null } | null;
  markRemoved(nick);
  db.transaction(() => {
    db.query("DELETE FROM profiles WHERE account = ? COLLATE NOCASE").run(nick);
    db.query("DELETE FROM notification_prefs WHERE nick = ? COLLATE NOCASE").run(nick);
    db.query("DELETE FROM closed_direct_conversations WHERE account_id = ?").run(accountId);
    db.query("DELETE FROM reply_thread_people WHERE nick = ? COLLATE NOCASE").run(nick);
    db.query("DELETE FROM reminders WHERE nick = ? COLLATE NOCASE").run(nick);
    db.query("DELETE FROM pair_requests WHERE owner = ? COLLATE NOCASE").run(nick);
    db.query("DELETE FROM founder_welcome_optin WHERE founder_account_id = ?").run(accountId);

    db.query("UPDATE accounts SET email = ?, role = 'member', theme = NULL WHERE nick = ? COLLATE NOCASE").run(`deleted-${accountId}@deleted.invalid`, nick);
  })();
  if (avatar?.avatar_path) await rm(avatar.avatar_path, { force: true }).catch(() => {});
}
