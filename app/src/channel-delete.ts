import { db } from "./db.ts";
import { channelInfo, defaultChannel, deleteChannelTree, isOpenChannel } from "./rooms.ts";
import { purgeChannelHistory, unregisterChannel } from "./grants.ts";
import { channelsChanged } from "./live.ts";

export function channelDeleteRefusal(channel: string): { error: string; status: 400 | 404 | 409 } | null {
  const info = channelInfo(channel);
  if (!info) return { error: "channel not found", status: 404 };
  if (info.visibility === "direct" || info.isGroup || /^#(?:t|dm)-/i.test(channel)) return { error: "Only channels can be deleted here.", status: 400 };
  if (channel === defaultChannel() || isOpenChannel(channel)) return { error: "The default channel can't be deleted.", status: 409 };
  return null;
}

export async function deleteChannelForGood(channel: string, actor: string): Promise<void> {
  const members = (db.query("SELECT nick FROM channel_members WHERE channel = ?").all(channel) as { nick: string }[]).map((row) => row.nick);

  await deleteChannelTree(channel, unregisterChannel, async (name) => { await purgeChannelHistory(name); });
  channelsChanged(channel, [...members, actor], false, { deleted: true });
}
