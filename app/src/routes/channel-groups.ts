import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { sameOriginJson, verifiedHuman, currentUser } from "../http/session.ts";
import { appError } from "../http/common.ts";
import { createLimiter, peerKey } from "../request-security.ts";
import { slircMode } from "../config.ts";
import { forgetGroupIcon, refreshGroupIcon, storeUploadedGroupIcon, storedGroupIcon, uploadedIcon } from "../group-icon.ts";
import { untrustedMediaHeaders } from "../http/media.ts";
import { channelDeleteRefusal, deleteChannelForGood } from "../channel-delete.ts";
import { refreshGroupReadme, storedGroupReadme } from "../group-readme.ts";
import { buildGroupExport } from "../group-export.ts";
import { instanceHost } from "../agent-connect.ts";
import { type GithubFetch } from "../github-app.ts";
import { fillGroupBlanks, repoDetails } from "../group-autofill.ts";
import { db } from "../db.ts";
import { ircChannelExists } from "../accounts.ts";
import { channelInfo, isMember, isOpenChannel, joinWorkspaceChannel, leaveChannel } from "../rooms.ts";
import { createChannel, setChannelTopic } from "../grants.ts";
import { channelsChanged } from "../live.ts";
import { opAdmins } from "../admin-ops.ts";
import { removeFromThreads, removeOwnerAgentsFromChannel } from "../http/agent-support.ts";
import {
  DEFAULT_GROUP_CHANNELS, DESCRIPTION_MAX, GROUP_CHANNEL_LIMIT, addGroupChannel, channelGroup, channelGroups, cleanLine, cleanLink, cleanRepo,
  createGroup, deleteGroup, groupChannelName, blockGroupOrigin, groupMemberCount, groupOfChannel, groupOrigin, groupPreviewChannel, headingTopic, removeGroupChannel,
  setGroupChannelHeading, updateGroup, validGroupSlug, canManageGroup, defaultHeading, type ChannelGroup,
} from "../channel-groups.ts";

export const groups = new Hono();

// Managing groups is admin-only. Writes need same Origin, JSON and the X-Slirc-Admin header, so a
// forged form cannot make or change one.
function admin(c: any, write: boolean): Response | null {
  c.header("Cache-Control", "no-store");
  const account = verifiedHuman(c);
  if (!account) return c.json({ error: "not signed in" }, currentUser(c) ? 403 : 401);
  if (account.role !== "admin") return c.json({ error: "admin required" }, 403);
  if (write && !sameOriginJson(c, "X-Slirc-Admin")) return c.json({ error: "same-origin request required" }, 403);
  return null;
}

// The group's icon is looked up in the background (group-icon.ts): making or changing a group
// never waits for another site, and a failed lookup just leaves the GitHub mark. Tests swap it.
let refreshIcon: typeof refreshGroupIcon = refreshGroupIcon;
export function setGroupIconRefresher(next: typeof refreshGroupIcon | null): void { refreshIcon = next ?? refreshGroupIcon; }
const iconLater = (slug: string) => { void refreshIcon(slug).catch(() => {}); void refreshReadme(slug).catch(() => {}); void fillBlanks(slug).catch(() => {}); };
// Blank description and website are filled from the repository at those same moments
// (group-autofill.ts). Tests answer GitHub's side through setGroupGithubFetch.
let githubFetch: GithubFetch | undefined;
export function setGroupGithubFetch(next: GithubFetch | undefined): void { githubFetch = next; }
const fillBlanks = (slug: string) => fillGroupBlanks(slug, { github: githubFetch });
// The README for #general's intro card is read the same way, at the same moments.
let refreshReadme: typeof refreshGroupReadme = refreshGroupReadme;
export function setGroupReadmeRefresher(next: typeof refreshGroupReadme | null): void { refreshReadme = next ?? refreshGroupReadme; }

const WEBSITE_ERROR = "Use a website address like example.com. Only web addresses can be saved.";

class GroupError extends Error {
  constructor(message: string, readonly status: 400 | 409) { super(message); }
}

const withCount = (group: ChannelGroup) => ({ ...group, memberCount: groupMemberCount(group.slug) });

// For admins: the group with the GitHub account that proved it administers the repository, and the
// member who connected it. An export of the group goes to that GitHub account and nobody else.
function forAdmin(group: ChannelGroup) {
  const origin = groupOrigin(group.slug);
  const requester = origin.createdBy ? (db.query("SELECT nick FROM accounts WHERE account_id = ?").get(origin.createdBy) as { nick: string } | null)?.nick ?? "" : "";
  return { ...withCount(group), githubId: origin.githubId, githubLogin: origin.githubLogin, requestedBy: origin.githubId ? requester : "", iconUploaded: !!storedGroupIcon(group.slug)?.uploaded };
}

// The heading doubles as the IRC topic. The app shows the heading from its own rows, so a topic
// Ergo refuses is logged and the request still succeeds.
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

// Put #<slug>-<name> into the group, creating it as a public channel when it does not exist yet.
// An existing channel is taken only when it is already public: a private channel, DM or thread
// never becomes part of a group.
async function addChannel(group: ChannelGroup, name: unknown, owner: string): Promise<string> {
  const channel = groupChannelName(group.slug, name);
  if (!channel) throw new GroupError("Use letters, numbers, dashes, or underscores. The full channel name can be up to 32 characters.", 400);
  if (group.channels.length >= GROUP_CHANNEL_LIMIT) throw new GroupError(`A project can have up to ${GROUP_CHANNEL_LIMIT} channels.`, 409);
  if (groupOfChannel(channel)) throw new GroupError("That channel is already in a project.", 409);
  if (isOpenChannel(channel)) throw new GroupError("That channel can't be added to a project.", 400);
  const info = channelInfo(channel);
  if (info) {
    const isThread = !!db.query("SELECT 1 FROM threads WHERE channel = ?").get(channel);
    if (info.visibility !== "workspace" || info.isGroup || isThread) throw new GroupError("Only public channels can be in a project.", 400);
  } else {
    if (await ircChannelExists(channel)) throw new GroupError("That channel name is taken.", 409);
    await createChannel(channel, owner, "workspace");
    db.transaction(() => {
      db.query("INSERT INTO channels (channel, owner, visibility, created_at) VALUES (?, ?, 'workspace', ?)").run(channel, owner, Date.now());
      db.query("INSERT INTO channel_members (channel, nick) VALUES (?, ?) ON CONFLICT DO NOTHING").run(channel, owner);
    })();
    channelsChanged(channel, [owner], true);
    void opAdmins(channel);
  }
  addGroupChannel(group.slug, channel);
  return channel;
}

const failed = (c: any, error: unknown, fallback: string) =>
  error instanceof GroupError ? c.json({ error: error.message }, error.status) : appError(c, error, fallback);

groups.get("/api/admin/groups", (c) => {
  const refused = admin(c, false);
  if (refused) return refused;
  return c.json({ groups: channelGroups().map(forAdmin), channelLimit: GROUP_CHANNEL_LIMIT });
});

groups.post("/api/admin/groups", bodyLimit({ maxSize: 8_192 }), async (c) => {
  const refused = admin(c, true);
  if (refused) return refused;
  const account = verifiedHuman(c)!;
  const body = await c.req.json().catch(() => ({})) as Record<string, unknown>;
  // The repository comes first: with one, every other field may be left blank and is read from
  // GitHub. Whatever the admin typed wins; GitHub only fills what is blank.
  const repo = cleanRepo(body.repo);
  if (repo === null) return c.json({ error: "Use a GitHub repository as owner/repo, or paste its GitHub link." }, 400);
  const blank = (value: unknown) => value === undefined || value === null || (typeof value === "string" && !value.trim());
  let name = blank(body.name) ? "" : cleanLine(body.name, 40);
  if (name === null) return c.json({ error: "Give the project a name of up to 40 characters." }, 400);
  let slug = blank(body.slug) ? "" : validGroupSlug(body.slug);
  if (slug === null) return c.json({ error: "Use 2 to 16 lowercase letters, numbers, or dashes for the short name." }, 400);
  let description = cleanLine(body.description ?? "", DESCRIPTION_MAX);
  if (description === null) return c.json({ error: `Keep the description to one line of up to ${DESCRIPTION_MAX} characters.` }, 400);
  let website = cleanLink(body.website);
  if (website === null) return c.json({ error: WEBSITE_ERROR }, 400);
  if (repo && (!name || !slug || !description || !website)) {
    const details = await repoDetails(repo, { github: githubFetch, wantDescription: !description });
    // Without an answer the group can still be made, as long as it has its two names.
    if (!details && (!name || !slug)) return c.json({ error: `GitHub could not be reached for ${repo}, or it is not a public repository. Type a Name and a Short name to create the project anyway.` }, 502);
    if (details) {
      name ||= details.name;
      if (!slug) {
        if (!details.slug) return c.json({ error: `${details.name || repo} can't be used as a short name. Type a Short name of 2 to 16 lowercase letters, numbers, or dashes.` }, 400);
        if (channelGroup(details.slug)) return c.json({ error: `The short name ${details.slug} is taken. Type another Short name.` }, 409);
        slug = details.slug;
      }
      description ||= details.description;
      website ||= details.website;
    }
  }
  if (!name) return c.json({ error: "Give the project a name of up to 40 characters." }, 400);
  if (!slug) return c.json({ error: "Use 2 to 16 lowercase letters, numbers, or dashes for the short name." }, 400);
  if (channelGroup(slug)) return c.json({ error: "That short name is taken." }, 409);
  createGroup({ slug, name, description, repo, website, createdBy: account.id });
  try {
    iconLater(slug);
    for (const channel of DEFAULT_GROUP_CHANNELS) await addChannel(channelGroup(slug)!, channel, account.nick);
    await applyTopics(slug);
    return c.json({ group: forAdmin(channelGroup(slug)!) }, 201);
  } catch (error) {
    // The group stays with the channels made so far; the admin adds the rest from its row.
    return failed(c, error, "Could not create every channel. Add the missing ones to the project.");
  }
});

groups.patch("/api/admin/groups/:slug", bodyLimit({ maxSize: 8_192 }), async (c) => {
  const refused = admin(c, true);
  if (refused) return refused;
  const group = channelGroup(c.req.param("slug"));
  if (!group) return c.json({ error: "project not found" }, 404);
  const body = await c.req.json().catch(() => ({})) as Record<string, unknown>;
  const patch: Parameters<typeof updateGroup>[1] = {};
  if (body.name !== undefined) {
    const name = cleanLine(body.name, 40);
    if (!name) return c.json({ error: "Give the project a name of up to 40 characters." }, 400);
    patch.name = name;
  }
  if (body.description !== undefined) {
    const description = cleanLine(body.description, DESCRIPTION_MAX);
    if (description === null) return c.json({ error: `Keep the description to one line of up to ${DESCRIPTION_MAX} characters.` }, 400);
    patch.description = description;
  }
  if (body.repo !== undefined) {
    const repo = cleanRepo(body.repo);
    if (repo === null) return c.json({ error: "Use a GitHub repository as owner/repo." }, 400);
    patch.repo = repo;
  }
  // The project's own site, shown on the group's public page. "" clears it. "example.com" is
  // saved as https://example.com (cleanLink has the whole rule).
  if (body.website !== undefined) {
    const website = cleanLink(body.website);
    if (website === null) return c.json({ error: WEBSITE_ERROR }, 400);
    patch.website = website;
  }
  if (body.status !== undefined) {
    if (body.status !== "active" && body.status !== "suspended") return c.json({ error: "Status must be active or suspended." }, 400);
    // A group still waiting for review has no channels; only Approve makes it active.
    if (group.status === "pending") return c.json({ error: "Approve or reject this project first." }, 409);
    patch.status = body.status;
  }
  updateGroup(group.slug, patch);
  // Suspending can also bar the repository and its GitHub account from connecting again.
  if (patch.status === "suspended" && body.block === true) blockGroupOrigin(group.slug);
  // Default headings name the repository, so a new one changes the topics too.
  if (patch.repo !== undefined && patch.repo !== group.repo) { iconLater(group.slug); await applyTopics(group.slug); }
  return c.json({ group: forAdmin(channelGroup(group.slug)!) });
});

// Deleting a group deletes its channels and their messages too, each one the way an admin's
// Delete channel does it (channel-delete.ts). It also rejects a pending request, which has no
// channels. With { block: true } the repository and the GitHub account that connected it cannot
// connect again.
//
// Only the channels listed for this group are touched, never a name that merely looks alike. They
// go one at a time: if one cannot be deleted, the work stops there and the group stays, holding
// the channels that are left, so the admin sees what remains and can try again.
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
    // The list is the group's own rows; the name is checked once more before anything is destroyed.
    if (channel !== groupChannelName(group.slug, name)) return stopped(channel, "it is not one of this project's channel names.");
    // A row for a channel that is already gone is only tidied away.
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
  // The icon, the README and the row go last, once no channel of the group is left.
  deleteGroup(group.slug);
  return c.body(null, 204);
});

// Upload icon: an admin's own SVG, PNG, JPEG or WebP for the group, sent as base64. It replaces the
// favicon and stays until it is removed (group-icon.ts has the checks).
const ICON_TYPES = /^image\/(svg\+xml|png|jpeg|webp)$/i;
groups.post("/api/admin/groups/:slug/icon", bodyLimit({ maxSize: 1_500_000, onError: (c) => c.json({ error: "The icon must be under 1 MB." }, 413) }), async (c) => {
  const refused = admin(c, true);
  if (refused) return refused;
  const slug = c.req.param("slug");
  if (!channelGroup(slug)) return c.json({ error: "project not found" }, 404);
  const body = await c.req.json().catch(() => ({})) as Record<string, unknown>;
  if (typeof body.mime !== "string" || !ICON_TYPES.test(body.mime) || typeof body.data !== "string" || !body.data) return c.json({ error: "Use an SVG, PNG, JPEG or WebP image." }, 400);
  let bytes: Uint8Array;
  try { bytes = Uint8Array.from(atob(body.data), (char) => char.charCodeAt(0)); } catch { return c.json({ error: "Use an SVG, PNG, JPEG or WebP image." }, 400); }
  const icon = await uploadedIcon(body.mime, bytes);
  if (!icon) return c.json({ error: /svg/i.test(body.mime) ? "That SVG can't be used. It must be under 100 KB, with no script and nothing loaded from outside the file." : "That file could not be read as a PNG, JPEG or WebP image." }, 400);
  // The admin's role or the group can be gone by the time the image is decoded.
  const still = verifiedHuman(c);
  if (!still || still.role !== "admin") return c.json({ error: "admin required" }, 403);
  if (!channelGroup(slug)) return c.json({ error: "project not found" }, 404);
  storeUploadedGroupIcon(slug, icon, still.nick);
  return c.json({ group: forAdmin(channelGroup(slug)!) });
});

// Remove icon: drop the uploaded icon and look the favicon up again, as for a new group.
groups.delete("/api/admin/groups/:slug/icon", async (c) => {
  const refused = admin(c, true);
  if (refused) return refused;
  const group = channelGroup(c.req.param("slug"));
  if (!group) return c.json({ error: "project not found" }, 404);
  forgetGroupIcon(group.slug);
  const found = await refreshIcon(group.slug);
  return c.json({ group: forAdmin(channelGroup(group.slug)!), found });
});

// Refresh README: read it from GitHub again now, and answer with the group as it then is.
groups.post("/api/admin/groups/:slug/readme", async (c) => {
  const refused = admin(c, true);
  if (refused) return refused;
  const group = channelGroup(c.req.param("slug"));
  if (!group) return c.json({ error: "project not found" }, 404);
  const found = await refreshReadme(group.slug);
  // The same press fills a blank description and website from the repository.
  await fillBlanks(group.slug);
  return c.json({ group: forAdmin(channelGroup(group.slug)!), found });
});

// The README text for the intro card in the group's #general. It is the repository's public
// README, so whoever may see the group may read it: a signed-in member, or anyone where the group
// has a public page. What is sent is the HTML this server rendered (readme-render.ts), never the
// README's own text, so the card can insert it as it is.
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

// The group's icon, this instance's own copy. Public like the workspace icon: it is a project's
// favicon, and the group's public page shows it signed out.
groups.get("/api/groups/:slug/icon", (c) => {
  const slug = c.req.param("slug");
  const icon = channelGroup(slug) ? storedGroupIcon(slug) : null;
  if (!icon) return c.body(null, 404);
  // The address carries the icon's version, so a copy can be kept for a day.
  const etag = `"group-icon-${icon.version}"`;
  const headers = { ...untrustedMediaHeaders(icon.mime, "group-icon"), "Cache-Control": "public, max-age=86400", ETag: etag };
  if (c.req.header("If-None-Match") === etag) return new Response(null, { status: 304, headers });
  return new Response(icon.data as BodyInit, { headers });
});

// Which channels Approve makes: the admin's pick, or all the defaults when none is sent. Names
// are short names like "issues"; duplicates count once.
export function approveChannels(slug: string, value: unknown): string[] | string {
  if (value === undefined) return DEFAULT_GROUP_CHANNELS;
  if (!Array.isArray(value)) return "Pick the channels as a list of names.";
  const names: string[] = [];
  for (const item of value) {
    const channel = groupChannelName(slug, item);
    if (!channel) return "Use letters, numbers, dashes, or underscores. The full channel name can be up to 32 characters.";
    const name = channel.slice(slug.length + 2);
    if (!names.includes(name)) names.push(name);
  }
  if (!names.length) return "Pick at least one channel.";
  if (names.length > GROUP_CHANNEL_LIMIT) return `A project can have up to ${GROUP_CHANNEL_LIMIT} channels.`;
  return names;
}

// Approve a group a member connected from GitHub: its channels are created now, owned by that
// member, and the group goes live. Until here it held no channels at all. The admin can pick which
// channels it gets with { channels: ["general", "issues"] }; without that it gets all five.
// Makes a pending group live: its channels are created, owned by the member who connected it.
// Approve calls it, and so does connecting when SLIRC_GROUP_APPROVAL is auto. A failure leaves the
// group pending with the channels made so far, so running it again finishes the work.
export async function activateGroup(slug: string, names: string[] = DEFAULT_GROUP_CHANNELS): Promise<void> {
  const group = channelGroup(slug);
  if (!group) throw new GroupError("project not found", 409);
  const { createdBy } = groupOrigin(group.slug);
  const owner = (db.query("SELECT nick FROM accounts WHERE account_id = ? AND kind = 'human' AND removed_at IS NULL").get(createdBy) as { nick: string } | null)?.nick;
  if (!owner) throw new GroupError("The member who connected this project is gone. Reject it.", 409);
  for (const name of names) {
    const current = channelGroup(group.slug)!;
    if (current.channels.some((item) => item.name === name)) continue;
    // Never adopt a channel someone made in the meantime under the group's name.
    const channel = groupChannelName(group.slug, name)!;
    if (channelInfo(channel)) throw new GroupError(`${channel} already exists, so this project can't be approved. Reject it.`, 409);
    await addChannel(current, name, owner);
  }
  updateGroup(group.slug, { status: "active" });
  iconLater(group.slug);
  await applyTopics(group.slug);
}

groups.post("/api/admin/groups/:slug/approve", bodyLimit({ maxSize: 4_096 }), async (c) => {
  const refused = admin(c, true);
  if (refused) return refused;
  const group = channelGroup(c.req.param("slug"));
  if (!group) return c.json({ error: "project not found" }, 404);
  if (group.status !== "pending") return c.json({ error: "This project is not waiting for approval." }, 409);
  const body = await c.req.json().catch(() => ({})) as Record<string, unknown>;
  const names = approveChannels(group.slug, body.channels);
  if (typeof names === "string") return c.json({ error: names }, 400);
  try {
    await activateGroup(group.slug, names);
    return c.json({ group: forAdmin(channelGroup(group.slug)!) });
  } catch (error) {
    // The group stays pending with the channels made so far; approving again finishes it.
    return failed(c, error, "Could not create every channel. Approve again to finish.");
  }
});

// Export one group as a zip (group-export.ts). Admin only. It is a plain GET so the browser
// downloads it as a file, which is why a request another site started is refused here: an export
// reads every channel and no other page should be able to set one off. One runs at a time.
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
    // The temporary file goes as soon as the download ends or is abandoned.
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

// Tests swap the builder to export without Ergo.
let buildExport: typeof buildGroupExport = buildGroupExport;
export function setGroupExportBuilder(builder: typeof buildGroupExport | null): void { buildExport = builder ?? buildGroupExport; }

groups.post("/api/admin/groups/:slug/channels", bodyLimit({ maxSize: 4_096 }), async (c) => {
  const refused = admin(c, true);
  if (refused) return refused;
  const group = channelGroup(c.req.param("slug"));
  if (!group) return c.json({ error: "project not found" }, 404);
  const body = await c.req.json().catch(() => ({})) as Record<string, unknown>;
  try {
    const channel = await addChannel(group, body.name, verifiedHuman(c)!.nick);
    await applyTopics(group.slug, channel);
    return c.json({ group: forAdmin(channelGroup(group.slug)!) }, 201);
  } catch (error) {
    return failed(c, error, "Could not add the channel.");
  }
});

// The channel's heading and link. Both empty goes back to the default for that channel name.
groups.patch("/api/admin/groups/:slug/channels/:channel", bodyLimit({ maxSize: 4_096 }), async (c) => {
  const refused = admin(c, true);
  if (refused) return refused;
  const group = channelGroup(c.req.param("slug"));
  const channel = `#${c.req.param("channel").replace(/^#+/, "").toLowerCase()}`;
  if (!group || !group.channels.some((item) => item.channel === channel)) return c.json({ error: "channel not found" }, 404);
  const body = await c.req.json().catch(() => ({})) as Record<string, unknown>;
  const heading = cleanLine(body.heading ?? "", 140);
  if (heading === null) return c.json({ error: "Keep the heading to one line of up to 140 characters." }, 400);
  const link = cleanLink(body.link);
  if (link === null) return c.json({ error: "Use a web address like example.com/page. Only web addresses can be saved." }, 400);
  setGroupChannelHeading(group.slug, channel, heading, link);
  await applyTopics(group.slug, channel);
  return c.json({ group: forAdmin(channelGroup(group.slug)!) });
});

// Takes the channel out of the group. The channel itself stays.
groups.delete("/api/admin/groups/:slug/channels/:channel", (c) => {
  const refused = admin(c, true);
  if (refused) return refused;
  const channel = `#${c.req.param("channel").replace(/^#+/, "").toLowerCase()}`;
  if (!removeGroupChannel(c.req.param("slug"), channel)) return c.json({ error: "channel not found" }, 404);
  return c.json({ group: forAdmin(channelGroup(c.req.param("slug"))!) });
});

// What the group's public page (/g/<slug>) shows a signed-out visitor: the group, its channels
// with their headings, and which channel the page may preview. Only active groups on the public
// playground answer; a private workspace has no signed-out pages. Member counts and nicks stay out.
const publicLimit = createLimiter({ limit: 120, windowMs: 10 * 60_000 });

export function publicGroup(slug: string) {
  if (slircMode() !== "public_playground") return null;
  const group = channelGroup(slug);
  if (!group || group.status !== "active") return null;
  return {
    slug: group.slug, name: group.name, description: group.description, repo: group.repo, website: group.website, iconUrl: group.iconUrl, readmeVersion: group.readmeVersion,
    channels: group.channels.map(({ channel, name, heading, link }) => ({ channel, name, heading, link })),
    preview: groupPreviewChannel(group.slug),
  };
}

// The README badge, in shields.io's endpoint format: "chat on Slirc | 123 members". It answers for
// any project with a public page, so a private workspace has no badges. shields.io asks from its own
// servers and keeps the answer for cacheSeconds, so the limit per address is generous.
const badgeLimit = createLimiter({ limit: 3_000, windowMs: 10 * 60_000 });

groups.get("/api/groups/:slug/badge", (c) => {
  if (!badgeLimit.check(peerKey(c))) return c.json({ error: "Too many requests. Try again later." }, 429);
  const group = publicGroup(c.req.param("slug").toLowerCase());
  if (!group) { c.header("Cache-Control", "no-store"); return c.json({ error: "project not found" }, 404); }
  const members = groupMemberCount(group.slug);
  c.header("Cache-Control", "public, max-age=300");
  return c.json({ schemaVersion: 1, label: "chat on Slirc", message: `${members} ${members === 1 ? "member" : "members"}`, color: "62f6a7", cacheSeconds: 300 });
});

// Every project with a public page, busiest first: for the projects page and anyone listing them.
// It holds only what each /g/<slug> page already shows signed out, plus the member count.
export function publicGroups() {
  if (slircMode() !== "public_playground") return [];
  return channelGroups("active")
    .map((group) => ({ slug: group.slug, name: group.name, description: group.description, repo: group.repo, website: group.website, iconUrl: group.iconUrl, memberCount: groupMemberCount(group.slug), url: `/g/${group.slug}` }))
    .sort((a, b) => b.memberCount - a.memberCount || a.name.localeCompare(b.name));
}

groups.get("/api/groups", (c) => {
  if (!publicLimit.check(peerKey(c))) return c.json({ error: "Too many requests. Try again later." }, 429);
  if (slircMode() !== "public_playground") return c.json({ error: "not found" }, 404);
  c.header("Cache-Control", "public, max-age=60");
  return c.json({ projects: publicGroups() });
});

const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]!);

// The projects page: one plain list, drawn here so it needs no script and loads fast from a link.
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

// Join every channel of an active group. Each one goes through the same check as joining a single
// public channel, so an archived channel is skipped and agents are refused.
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

// Leave every channel of the group this person is in, the way leaving each one would.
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
      await removeFromThreads(account.nick, channel, "Left the channel", info.owner === account.nick);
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


// A maintainer's own page for a live group: the five channels, each on or off, and their headings.
// The member who connected the group runs it; an admin may too. Writes need same Origin, JSON and
// the X-Slirc-Groups header.
function manager(c: any, write: boolean): { group: ChannelGroup; nick: string; admin: boolean } | Response {
  c.header("Cache-Control", "no-store");
  const account = verifiedHuman(c);
  if (!account) return c.json({ error: "verified account required" }, currentUser(c) ? 403 : 401);
  if (write && !sameOriginJson(c, "X-Slirc-Groups")) return c.json({ error: "same-origin request required" }, 403);
  const group = channelGroup(c.req.param("slug"));
  // Someone who can't manage the group learns nothing about it here.
  if (!group || group.status !== "active" || !canManageGroup(group.slug, account)) return c.json({ error: "project not found" }, 404);
  return { group, nick: account.nick, admin: account.role === "admin" };
}

// One of the five standard names, or null.
const standardName = (value: string): string | null => {
  const name = value.replace(/^#+/, "").toLowerCase();
  return DEFAULT_GROUP_CHANNELS.includes(name) ? name : null;
};

// The five channels in their fixed order. A channel that is off still has its default heading, so
// the page can show what turning it on brings. "written" means the maintainer changed the heading.
export function manageView(group: ChannelGroup) {
  return {
    slug: group.slug, name: group.name, description: group.description, repo: group.repo, website: group.website, iconUrl: group.iconUrl,
    // Only a project with a public page has a badge to show.
    badge: !!publicGroup(group.slug),
    channels: DEFAULT_GROUP_CHANNELS.map((name) => {
      const channel = groupChannelName(group.slug, name)!;
      const member = group.channels.find((item) => item.channel === channel);
      const fallback = defaultHeading(group.repo, name);
      return {
        name, channel, on: !!member,
        heading: member?.heading ?? fallback.heading, link: member?.link ?? fallback.link,
        defaultHeading: fallback.heading, defaultLink: fallback.link,
        written: !!member && (member.heading !== fallback.heading || member.link !== fallback.link),
      };
    }),
  };
}

groups.get("/api/groups/:slug/manage", (c) => {
  const found = manager(c, false);
  if (found instanceof Response) return found;
  return c.json({ group: manageView(found.group) });
});

// On puts #<slug>-<name> in the group: made fresh, or taken back with its members and messages
// when it was switched off before. Off takes it out of the group and keeps it as a plain public
// channel, so nothing is lost. GitHub events for a channel that is off are dropped, not queued
// (routes/projects.ts finds no channel for them).
groups.put("/api/groups/:slug/channels/:name", bodyLimit({ maxSize: 1_024 }), async (c) => {
  const found = manager(c, true);
  if (found instanceof Response) return found;
  const { group, nick, admin: isAdmin } = found;
  const name = standardName(c.req.param("name"));
  if (!name) return c.json({ error: "channel not found" }, 404);
  const body = await c.req.json().catch(() => ({})) as Record<string, unknown>;
  if (typeof body.on !== "boolean") return c.json({ error: "Send on as true or false." }, 400);
  const channel = groupChannelName(group.slug, name)!;
  const inGroup = group.channels.some((item) => item.channel === channel);
  try {
    if (body.on && !inGroup) {
      // A channel someone else made under this name is never taken over by a maintainer.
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

// The heading and link of a channel that is on. Both empty goes back to the default.
groups.patch("/api/groups/:slug/channels/:name", bodyLimit({ maxSize: 4_096 }), async (c) => {
  const found = manager(c, true);
  if (found instanceof Response) return found;
  const { group } = found;
  const name = standardName(c.req.param("name"));
  const channel = name ? groupChannelName(group.slug, name)! : "";
  if (!name || !group.channels.some((item) => item.channel === channel)) return c.json({ error: "channel not found" }, 404);
  const body = await c.req.json().catch(() => ({})) as Record<string, unknown>;
  const heading = cleanLine(body.heading ?? "", 140);
  if (heading === null) return c.json({ error: "Keep the heading to one line of up to 140 characters." }, 400);
  const link = cleanLink(body.link);
  if (link === null) return c.json({ error: "Use a web address like example.com/page. Only web addresses can be saved." }, 400);
  setGroupChannelHeading(group.slug, channel, heading, link);
  await applyTopics(group.slug, channel);
  return c.json({ group: manageView(channelGroup(group.slug)!) });
});
