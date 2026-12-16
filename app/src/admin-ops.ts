import { db } from "./db.ts";
import { grantChannelOps } from "./grants.ts";
import { openChannels } from "./rooms.ts";

export function adminNicks(): string[] {
  return (db.query("SELECT nick FROM accounts WHERE kind = 'human' AND role = 'admin' AND verified_at IS NOT NULL ORDER BY nick").all() as { nick: string }[])
    .map((row) => row.nick);
}

export function adminOpChannels(): string[] {
  const rows = db.query(`SELECT c.channel FROM channels c
      WHERE c.visibility <> 'direct' AND c.is_group = 0 AND c.channel NOT LIKE '#t-%'
      ORDER BY c.channel`).all() as { channel: string }[];
  return [...new Set([...openChannels, ...rows.map((row) => row.channel)])];
}

export async function opAdmins(channel: string): Promise<void> {
  if (!adminOpChannels().includes(channel.toLowerCase())) return;
  await grantChannelOps(channel, adminNicks()).catch((error) => {
    console.error(`admin ops for ${channel}:`, error instanceof Error ? error.message : error);
  });
}

export async function backfillAdminOps(): Promise<{ channels: number; failed: number; firstError: string }> {
  const admins = adminNicks();
  const channels = admins.length ? adminOpChannels() : [];
  let failed = 0, firstError = "";
  for (const channel of channels) {
    try {
      await grantChannelOps(channel, admins);
    } catch (error) {
      failed++;
      firstError ||= `${channel}: ${error instanceof Error ? error.message : String(error)}`;
    }
  }
  return { channels: channels.length, failed, firstError };
}
