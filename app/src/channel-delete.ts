// Deleting a channel for good, in one place. The admin's Delete channel and deleting a channel
// group both go through here, so a channel always goes the same way: its threads first, Ergo's
// history purged over IRC, the room unregistered, then members, invites, uploads and app rows,
// and every open sidebar told. Nothing here touches Ergo's history database directly.

import { db } from "./db.ts";
import { channelInfo, defaultChannel, deleteChannelTree, isOpenChannel } from "./rooms.ts";
import { purgeChannelHistory, unregisterChannel } from "./grants.ts";
import { deleteScopedLinks } from "./links.ts";
import { channelsChanged } from "./live.ts";

// Why this channel cannot be deleted, or null when it can. DMs, group DMs and threads have their
// own delete paths; the default and configured open channels are where people land, so they stay.
export function channelDeleteRefusal(channel: string): { error: string; status: 400 | 404 | 409 } | null {
  const info = channelInfo(channel);
  if (!info) return { error: "channel not found", status: 404 };
  if (info.visibility === "direct" || info.isGroup || /^#(?:t|dm)-/i.test(channel)) return { error: "Only channels can be deleted here.", status: 400 };
  if (channel === defaultChannel() || isOpenChannel(channel)) return { error: "The default channel can't be deleted.", status: 409 };
  return null;
}

// Call only after channelDeleteRefusal said yes. `actor` is the admin doing it, whose own pages
// are told too. Throws when Ergo could not unregister the room; nothing in SQLite has changed for
// that channel then.
export async function deleteChannelForGood(channel: string, actor: string): Promise<void> {
  const members = (db.query("SELECT nick FROM channel_members WHERE channel = ?").all(channel) as { nick: string }[]).map((row) => row.nick);
  // Unregistering alone leaves Ergo's history behind. deleteChannelTree clears each channel (and
  // every child thread) first, so a later room of the same name starts empty.
  await deleteChannelTree(channel, unregisterChannel, async (name) => { await purgeChannelHistory(name); });
  // Links kept for this channel's members alone go with it.
  deleteScopedLinks(channel);
  channelsChanged(channel, [...members, actor], false, { deleted: true });
}
