import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { sameOriginJson, verifiedHuman, currentUser } from "../http/session.ts";
import { appError } from "../http/common.ts";
import { createLimiter, peerKey } from "../request-security.ts";
import { slircMode } from "../config.ts";
import { refreshGroupIcon, storedGroupIcon } from "../group-icon.ts";
import { untrustedMediaHeaders } from "../http/media.ts";
import { channelDeleteRefusal, deleteChannelForGood } from "../channel-delete.ts";
import { refreshGroupReadme, storedGroupReadme } from "../group-readme.ts";
import { buildGroupExport } from "../group-export.ts";
import { MAX_EXPORT_BYTES, parseDiscordExport, stageDiscord } from "../discord-import.ts";
import { instanceHost } from "../agent-connect.ts";
import { db } from "../db.ts";
import { BADGE_SVG } from "../badge-logo.ts";
import { ircChannelExists } from "../accounts.ts";
import { channelInfo, isMember, isOpenChannel, joinWorkspaceChannel, leaveChannel } from "../rooms.ts";
import { createChannel, setChannelTopic } from "../grants.ts";
import { channelsChanged } from "../live.ts";
import { opAdmins } from "../admin-ops.ts";
import { removeOwnerAgentsFromChannel } from "../http/agent-support.ts";
import {
  DEFAULT_GROUP_CHANNELS, GROUP_CHANNEL_LIMIT, addGroupChannel, channelGroup, channelGroups, cleanLine, cleanLink,
  deleteGroup, groupChannelName, blockGroupOrigin, groupMemberCount, groupOfChannel, groupOrigin, groupPreviewChannel, headingTopic, isGroupPreviewChannel, removeGroupChannel,
  setGroupChannelHeading, updateGroup, canManageGroup, defaultHeading, type ChannelGroup, type GroupChannel,
} from "../channel-groups.ts";

export const groups = new Hono();

function admin(c: any, write: boolean): Response | null {
  c.header("Cache-Control", "no-store");
  const account = verifiedHuman(c);
  if (!account) return c.json({ error: "not signed in" }, currentUser(c) ? 403 : 401);
  if (account.role !== "admin") return c.json({ error: "admin required" }, 403);
  if (write && !sameOriginJson(c, "X-Slirc-Admin")) return c.json({ error: "same-origin request required" }, 403);
  return null;
}

let refreshIcon: typeof refreshGroupIcon = refreshGroupIcon;
export function setGroupIconRefresher(next: typeof refreshGroupIcon | null): void { refreshIcon = next ?? refreshGroupIcon; }
const iconLater = (slug: string) => { void refreshIcon(slug).catch(() => {}); void refreshReadme(slug).catch(() => {}); };
let refreshReadme: typeof refreshGroupReadme = refreshGroupReadme;
export function setGroupReadmeRefresher(next: typeof refreshGroupReadme | null): void { refreshReadme = next ?? refreshGroupReadme; }

class GroupError extends Error {
  constructor(message: string, readonly status: 400 | 409) { super(message); }
}

const withCount = (group: ChannelGroup) => ({ ...group, memberCount: groupMemberCount(group.slug) });

function forAdmin(group: ChannelGroup) {
  const origin = groupOrigin(group.slug);
  const requester = origin.createdBy ? (db.query("SELECT nick FROM accounts WHERE account_id = ?").get(origin.createdBy) as { nick: string } | null)?.nick ?? "" : "";
  return { ...withCount(group), githubId: origin.githubId, githubLogin: origin.githubLogin, requestedBy: origin.githubId ? requester : "" };
}

async function applyTopics(slug: string, only?: string): Promise<void> {
  for (const channel of channelGroup(slug)?.channels ?? []) {
    if (only && channel.channel !== only) continue;
    const topic = headingTopic(channel);
    if ((channelInfo(channel.channel)?.topic ?? "") === topic) continue;
    try {
      await setChannelTopic(channel.channel, topic);
      db.query("UPDATE channels SET topic = ? WHERE channel = ?").run(topic, channel.channel);
    } catch (error) {
      console.error(`group topic failed for ${channel.channel}:`, error);
    }
  }
}

async function addChannel(group: ChannelGroup, name: unknown, owner: string): Promise<string> {
  const channel = groupChannelName(group.slug, name);
  if (!channel) throw new GroupError("Use letters, numbers, dashes, or underscores. The full channel name can be up to 32 characters.", 400);
  if (group.channels.length >= GROUP_CHANNEL_LIMIT) throw new GroupError(`A project can have up to ${GROUP_CHANNEL_LIMIT} channels.`, 409);
  if (groupOfChannel(channel)) throw new GroupError("That channel is already in a project.", 409);
  if (isOpenChannel(channel)) throw new GroupError("That channel can't be added to a project.", 400);
  const existingMembers = (db.query(`SELECT DISTINCT m.nick FROM channel_group_members g
    JOIN channel_members m ON m.channel = g.channel
    JOIN accounts a ON a.nick = m.nick COLLATE NOCASE AND a.kind = 'human' AND a.removed_at IS NULL
    WHERE g.group_slug = ?`).all(group.slug) as { nick: string }[]).map((row) => row.nick);
  const targets = [...new Map([owner, ...existingMembers].map((nick) => [nick.toLowerCase(), nick])).values()];
  const info = channelInfo(channel);
  let joined: string[] = [];
  if (info) {
    if (info.visibility !== "workspace" || info.isGroup) throw new GroupError("Only public channels can be in a project.", 400);
    joined = targets.filter((nick) => !isMember(nick, channel) && joinWorkspaceChannel(nick, channel));
  } else {
    if (await ircChannelExists(channel)) throw new GroupError("That channel name is taken.", 409);
    await createChannel(channel, owner, "workspace");
    db.transaction(() => {
      db.query("INSERT INTO channels (channel, owner, visibility, created_at) VALUES (?, ?, 'workspace', ?)").run(channel, owner, Date.now());
      for (const nick of targets) db.query("INSERT INTO channel_members (channel, nick) VALUES (?, ?) ON CONFLICT DO NOTHING").run(channel, nick);
    })();
    joined = targets;
    void opAdmins(channel);
  }
  addGroupChannel(group.slug, channel);
  if (joined.length) channelsChanged(channel, joined, true);
  return channel;
}

const failed = (c: any, error: unknown, fallback: string) =>
  error instanceof GroupError ? c.json({ error: error.message }, error.status) : appError(c, error, fallback);

groups.get("/api/admin/groups", (c) => {
  const refused = admin(c, false);
  if (refused) return refused;
  return c.json({ groups: channelGroups().map(forAdmin), channelLimit: GROUP_CHANNEL_LIMIT });
});

groups.patch("/api/admin/groups/:slug", bodyLimit({ maxSize: 1_024 }), async (c) => {
  const refused = admin(c, true);
  if (refused) return refused;
  const group = channelGroup(c.req.param("slug"));
  if (!group) return c.json({ error: "project not found" }, 404);
  const body = await c.req.json().catch(() => ({})) as Record<string, unknown>;
  if (body.status !== "active" && body.status !== "suspended") return c.json({ error: "Status must be active or suspended." }, 400);
  updateGroup(group.slug, { status: body.status });
  if (body.status === "suspended" && body.block === true) blockGroupOrigin(group.slug);
  return c.json({ group: forAdmin(channelGroup(group.slug)!) });
});

groups.delete("/api/admin/groups/:slug", async (c) => {
  const refused = admin(c, true);
  if (refused) return refused;
  const group = channelGroup(c.req.param("slug"));
  if (!group) return c.json({ error: "project not found" }, 404);
  const actor = verifiedHuman(c)!.nick;
  const body = await c.req.json().catch(() => ({})) as Record<string, unknown>;
  if (body.block === true) blockGroupOrigin(group.slug);
  const stopped = (channel: string, reason: string) => c.json({
    error: `Could not delete ${channel}: ${reason} The project still has the channels that are left. Try again.`, channel, group: forAdmin(channelGroup(group.slug)!),
  }, 409);
  for (const { channel, name } of group.channels) {

    if (channel !== groupChannelName(group.slug, name)) return stopped(channel, "it is not one of this project's channel names.");

    if (!channelInfo(channel)) { removeGroupChannel(group.slug, channel); continue; }
    const refusal = channelDeleteRefusal(channel);
    if (refusal) return stopped(channel, refusal.error);
    try {
      await deleteChannelForGood(channel, actor);
    } catch (error) {
      console.error(`deleting ${channel} of group ${group.slug} failed:`, error);
      return stopped(channel, error instanceof Error ? `${error.message}.` : "the IRC server did not answer.");
    }
  }

  deleteGroup(group.slug);
  return c.body(null, 204);
});

groups.post("/api/admin/groups/:slug/readme", async (c) => {
  const refused = admin(c, true);
  if (refused) return refused;
  const group = channelGroup(c.req.param("slug"));
  if (!group) return c.json({ error: "project not found" }, 404);
  const found = await refreshReadme(group.slug);
  return c.json({ group: forAdmin(channelGroup(group.slug)!), found });
});

groups.get("/api/groups/:slug/readme", (c) => {
  const slug = c.req.param("slug");
  const group = channelGroup(slug);
  if (!group || group.status !== "active" || (!verifiedHuman(c) && !publicGroup(slug))) return c.json({ error: "project not found" }, 404);
  const readme = storedGroupReadme(slug);
  if (!readme) return c.json({ error: "no README" }, 404);
  c.header("Cache-Control", "private, max-age=300");
  c.header("X-Content-Type-Options", "nosniff");
  return c.json({ slug, repo: readme.repo, version: readme.version, html: readme.html, preview: readme.preview, more: readme.more });
});

groups.get("/api/groups/:slug/icon", (c) => {
  const slug = c.req.param("slug");
  const icon = channelGroup(slug) ? storedGroupIcon(slug) : null;
  if (!icon) return c.body(null, 404);

  const etag = `"group-icon-${icon.version}"`;
  const headers = { ...untrustedMediaHeaders(icon.mime, "group-icon"), "Cache-Control": "public, max-age=86400", ETag: etag };
  if (c.req.header("If-None-Match") === etag) return new Response(null, { status: 304, headers });
  return new Response(icon.data as BodyInit, { headers });
});

export async function activateGroup(slug: string, names: string[] = DEFAULT_GROUP_CHANNELS): Promise<void> {
  const group = channelGroup(slug);
  if (!group) throw new GroupError("project not found", 409);
  const { createdBy } = groupOrigin(group.slug);
  const owner = (db.query("SELECT nick FROM accounts WHERE account_id = ? AND kind = 'human' AND removed_at IS NULL").get(createdBy) as { nick: string } | null)?.nick;
  if (!owner) throw new GroupError("The member who connected this project is gone. Reject it.", 409);
  for (const name of names) {
    const current = channelGroup(group.slug)!;
    if (current.channels.some((item) => item.name === name)) continue;

    const channel = groupChannelName(group.slug, name)!;
    if (channelInfo(channel)) throw new GroupError(`${channel} already exists, so this project can't be approved. Reject it.`, 409);
    await addChannel(current, name, owner);
  }
  updateGroup(group.slug, { status: "active" });
  iconLater(group.slug);
  await applyTopics(group.slug);
}

let exporting = false;

groups.get("/api/admin/groups/:slug/export", async (c) => {
  const refused = admin(c, false);
  if (refused) return refused;
  if (["cross-site", "same-site"].includes(c.req.header("Sec-Fetch-Site") || "")) return c.json({ error: "same-origin request required" }, 403);
  const slug = c.req.param("slug");
  if (!channelGroup(slug)) return c.json({ error: "project not found" }, 404);
  if (exporting) return c.json({ error: "Another export is running. Try again when it finishes." }, 409);
  exporting = true;
  try {
    const built = await buildExport(slug, { host: instanceHost() });
    const file = Bun.file(built.path);
    const reader = file.stream().getReader();

    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        const { done, value } = await reader.read();
        if (done) { controller.close(); await built.cleanup(); } else controller.enqueue(value);
      },
      async cancel() { await reader.cancel().catch(() => {}); await built.cleanup(); },
    });
    return new Response(body, { headers: {
      "Content-Type": "application/zip", "Content-Length": String(file.size), "Cache-Control": "no-store",
      "Content-Disposition": `attachment; filename="${built.filename}"`, "X-Content-Type-Options": "nosniff",
    } });
  } catch (error) {
    return appError(c, error, "Could not export the project.");
  } finally {
    exporting = false;
  }
});

let buildExport: typeof buildGroupExport = buildGroupExport;
export function setGroupExportBuilder(builder: typeof buildGroupExport | null): void { buildExport = builder ?? buildGroupExport; }

const discordExport = async (c: any) => parseDiscordExport(await c.req.text(), c.req.query("channel") ? { channel: c.req.query("channel") } : {});

groups.post("/api/admin/discord-import/doctor", bodyLimit({ maxSize: MAX_EXPORT_BYTES }), async (c) => {
  const refused = admin(c, true);
  if (refused) return refused;
  return c.json({ doctor: (await discordExport(c)).doctor });
});

groups.post("/api/admin/discord-import", bodyLimit({ maxSize: MAX_EXPORT_BYTES }), async (c) => {
  const refused = admin(c, true);
  if (refused) return refused;
  const parsed = await discordExport(c);
  if (!parsed.doctor.ok) return c.json({ doctor: parsed.doctor }, 400);
  const channel = channelInfo(parsed.channel)?.channel ?? (isOpenChannel(parsed.channel) ? parsed.channel : "");
  if (!channel) return c.json({ doctor: parsed.doctor, error: `${parsed.channel} does not exist here. Create it, then import.` }, 409);
  const staged = await stageDiscord(channel, parsed.messages);
  return c.json({ doctor: parsed.doctor, channel, staged, next: "bun scripts/import-discord.ts drain --history-db /ergo/ergo_history.db --ergo-stopped" });
});

const publicLimit = createLimiter({ limit: 120, windowMs: 10 * 60_000 });

export function publicGroup(slug: string) {
  if (slircMode() !== "public_playground") return null;
  const group = channelGroup(slug);
  if (!group || group.status !== "active") return null;
  return {
    slug: group.slug, name: group.name, description: group.description, repo: group.repo, website: group.website, iconUrl: group.iconUrl, readmeVersion: group.readmeVersion,
    channels: group.channels.filter((item) => isGroupPreviewChannel(item.channel)).map(({ channel, name, heading, link }) => ({ channel, name, heading, link })),
    preview: groupPreviewChannel(group.slug),
  };
}

const badgeLimit = createLimiter({ limit: 3_000, windowMs: 10 * 60_000 });

groups.get("/api/groups/:slug/badge", (c) => {
  if (!badgeLimit.check(peerKey(c))) return c.json({ error: "Too many requests. Try again later." }, 429);
  const group = publicGroup(c.req.param("slug").toLowerCase());
  if (!group) { c.header("Cache-Control", "no-store"); return c.json({ error: "project not found" }, 404); }
  c.header("Cache-Control", "public, max-age=300");
  c.header("Content-Type", "image/svg+xml; charset=utf-8");
  return c.body(BADGE_SVG);
});

export function publicGroups() {
  if (slircMode() !== "public_playground") return [];
  return channelGroups("active")
    .map((group) => ({ slug: group.slug, name: group.name, description: group.description, repo: group.repo, website: group.website, iconUrl: group.iconUrl, memberCount: groupMemberCount(group.slug), url: `/#${group.slug}-general` }))
    .sort((a, b) => b.memberCount - a.memberCount || a.name.localeCompare(b.name));
}

groups.get("/api/groups", (c) => {
  if (!publicLimit.check(peerKey(c))) return c.json({ error: "Too many requests. Try again later." }, 429);
  if (slircMode() !== "public_playground") return c.json({ error: "not found" }, 404);
  c.header("Cache-Control", "public, max-age=60");
  return c.json({ projects: publicGroups() });
});

const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]!);

groups.get("/projects", (c) => {
  if (!publicLimit.check(peerKey(c))) return c.text("Too many requests. Try again later.", 429);
  if (slircMode() !== "public_playground") return c.notFound();
  c.header("Cache-Control", "public, max-age=60");
  const rows = publicGroups().map((group) => {
    const icon = group.iconUrl ? `<img src="${escapeHtml(group.iconUrl)}" alt="" width="32" height="32">` : `<span class="mark" aria-hidden="true"></span>`;
    const members = `${group.memberCount} ${group.memberCount === 1 ? "member" : "members"}`;
    return `<li><a href="${escapeHtml(group.url)}">${icon}<span><strong>${escapeHtml(group.name)}</strong><small>${escapeHtml([group.description, group.repo, members].filter(Boolean).join(" · "))}</small></span></a></li>`;
  }).join("\n");
  return c.html(`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Projects on Slirc</title>
  <meta name="description" content="Open-source projects that chat on Slirc.">
  <style>
    :root { color-scheme: light dark; --bg: #0f0f1a; --text: #cdd6f4; --muted: #969db8; --line: #262637; --brand: #62f6a7; }
    @media (prefers-color-scheme: light) { :root { --bg: #f8f8fb; --text: #1e1e2e; --muted: #5c5f77; --line: #dcdce6; --brand: #12804a; } }
    body { margin: 0; background: var(--bg); color: var(--text); font: 1rem/1.5 system-ui, sans-serif; }
    main { width: min(40rem, calc(100% - 2rem)); margin: 3rem auto; }
    h1 { margin: 0 0 .25rem; font-size: 1.6rem; }
    p { margin: 0 0 1.5rem; color: var(--muted); }
    a { color: var(--brand); }
    ul { margin: 0; padding: 0; list-style: none; border-top: 1px solid var(--line); }
    li a { display: flex; gap: .75rem; align-items: center; padding: .75rem 0; border-bottom: 1px solid var(--line); color: inherit; text-decoration: none; }
    li a:hover strong, li a:focus-visible strong { color: var(--brand); }
    li img, .mark { flex: 0 0 auto; width: 2rem; height: 2rem; border-radius: .4rem; object-fit: contain; }
    .mark { background: var(--line); }
    li span { display: grid; min-width: 0; }
    small { overflow: hidden; color: var(--muted); text-overflow: ellipsis; white-space: nowrap; }
  </style>
</head>
<body>
  <main>
    <h1>Projects on Slirc</h1>
    <p>Open-source projects that chat here. Have one? <a href="/new">Add your project</a>.</p>
    ${rows ? `<ul>${rows}</ul>` : "<p>No projects yet.</p>"}
  </main>
</body>
</html>`);
});

groups.get("/api/groups/:slug/public", (c) => {
  c.header("Cache-Control", "no-store");
  if (!publicLimit.check(peerKey(c))) return c.json({ error: "Too many requests. Try again later." }, 429);
  const group = publicGroup(c.req.param("slug").toLowerCase());
  return group ? c.json({ group }) : c.json({ error: "project not found" }, 404);
});

groups.post("/api/groups/:slug/join", (c) => {
  const account = verifiedHuman(c);
  if (!account) return c.json({ error: "verified account required" }, currentUser(c) ? 403 : 401);
  if (!sameOriginJson(c, "X-Slirc-Groups")) return c.json({ error: "same-origin request required" }, 403);
  const group = channelGroup(c.req.param("slug"));
  if (!group || group.status !== "active") return c.json({ error: "project not found" }, 404);
  const joined = group.channels.map((item) => item.channel).filter((channel) => joinWorkspaceChannel(account.nick, channel));
  for (const channel of joined) channelsChanged(channel, [account.nick], true);
  return c.json({ slug: group.slug, channels: joined });
});

groups.delete("/api/groups/:slug/membership", async (c) => {
  const account = verifiedHuman(c);
  if (!account) return c.json({ error: "verified account required" }, currentUser(c) ? 403 : 401);
  if (!sameOriginJson(c, "X-Slirc-Groups")) return c.json({ error: "same-origin request required" }, 403);
  const group = channelGroup(c.req.param("slug"));
  if (!group) return c.json({ error: "project not found" }, 404);
  const left: string[] = [];
  try {
    for (const { channel } of group.channels) {
      const info = channelInfo(channel);
      if (!info || !isMember(account.nick, channel)) continue;
      if (!leaveChannel(account.nick, channel)) continue;
      channelsChanged(channel, [account.nick], false);
      await removeOwnerAgentsFromChannel(account.nick, channel);
      left.push(channel);
    }
    return c.json({ slug: group.slug, channels: left });
  } catch (error) {
    return appError(c, error, "Could not leave the project.", { channels: left });
  }
});

function manager(c: any, write: boolean): { group: ChannelGroup; nick: string; admin: boolean } | Response {
  c.header("Cache-Control", "no-store");
  const account = verifiedHuman(c);
  if (!account) return c.json({ error: "verified account required" }, currentUser(c) ? 403 : 401);
  if (write && !sameOriginJson(c, "X-Slirc-Groups")) return c.json({ error: "same-origin request required" }, 403);
  const group = channelGroup(c.req.param("slug"));

  if (!group || group.status !== "active" || !canManageGroup(group.slug, account)) return c.json({ error: "project not found" }, 404);
  return { group, nick: account.nick, admin: account.role === "admin" };
}

export function manageView(group: ChannelGroup) {
  const toRow = (name: string, member?: GroupChannel) => {
    const channel = member?.channel ?? groupChannelName(group.slug, name)!;
    const fallback = defaultHeading(group.repo, name);
    return {
      name, channel, on: !!member,
      heading: member?.heading ?? fallback.heading, link: member?.link ?? fallback.link,
      defaultHeading: fallback.heading, defaultLink: fallback.link,
      written: !!member && (member.heading !== fallback.heading || member.link !== fallback.link),
    };
  };
  return {
    slug: group.slug, name: group.name, description: group.description, repo: group.repo, website: group.website, iconUrl: group.iconUrl,

    badge: !!publicGroup(group.slug),
    channels: [
      ...DEFAULT_GROUP_CHANNELS.map((name) => toRow(name, group.channels.find((item) => item.name === name))),
      ...group.channels.filter((item) => !DEFAULT_GROUP_CHANNELS.includes(item.name)).map((item) => toRow(item.name, item)),
    ],
  };
}

groups.get("/api/groups/:slug/manage", (c) => {
  const found = manager(c, false);
  if (found instanceof Response) return found;
  return c.json({ group: manageView(found.group) });
});

groups.put("/api/groups/:slug/channels/:name", bodyLimit({ maxSize: 1_024 }), async (c) => {
  const found = manager(c, true);
  if (found instanceof Response) return found;
  const { group, nick, admin: isAdmin } = found;
  const name = c.req.param("name").trim().replace(/^#+/, "").toLowerCase();
  const channel = groupChannelName(group.slug, name);
  if (!channel) return c.json({ error: "Use letters, numbers, dashes, or underscores. The full channel name can be up to 32 characters." }, 400);
  const body = await c.req.json().catch(() => ({})) as Record<string, unknown>;
  if (typeof body.on !== "boolean") return c.json({ error: "Send on as true or false." }, 400);
  const inGroup = group.channels.some((item) => item.channel === channel);
  try {
    if (body.on && !inGroup) {

      const info = channelInfo(channel);
      if (info && !isAdmin && info.owner.toLowerCase() !== nick.toLowerCase()) throw new GroupError(`${channel} already exists and belongs to someone else. Ask an admin.`, 409);
      await addChannel(group, name, nick);
      await applyTopics(group.slug, channel);
    } else if (!body.on && inGroup) {
      removeGroupChannel(group.slug, channel);
    }
    return c.json({ group: manageView(channelGroup(group.slug)!) });
  } catch (error) {
    return failed(c, error, "Could not change the channel.");
  }
});

groups.patch("/api/groups/:slug/channels/:name", bodyLimit({ maxSize: 4_096 }), async (c) => {
  const found = manager(c, true);
  if (found instanceof Response) return found;
  const { group } = found;
  const channel = groupChannelName(group.slug, c.req.param("name"));
  if (!channel || !group.channels.some((item) => item.channel === channel)) return c.json({ error: "channel not found" }, 404);
  const body = await c.req.json().catch(() => ({})) as Record<string, unknown>;
  const heading = cleanLine(body.heading ?? "", 140);
  if (heading === null) return c.json({ error: "Keep the heading to one line of up to 140 characters." }, 400);
  const link = cleanLink(body.link);
  if (link === null) return c.json({ error: "Use a web address like example.com/page. Only web addresses can be saved." }, 400);
  setGroupChannelHeading(group.slug, channel, heading, link);
  await applyTopics(group.slug, channel);
  return c.json({ group: manageView(channelGroup(group.slug)!) });
});
