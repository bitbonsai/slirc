// Channel groups: a project's channels shown under one collapsible sidebar header. Ergo owns the
// channels, their members and history; this file owns which channels belong to which group, the
// group's repository, and the one-line heading each channel shows. Group channels are always
// public (workspace) channels named #<slug>-<name>.

import { db } from "./db.ts";
import { parseRepoInput, repoLabel } from "./github-projects.ts";

export const GROUP_CHANNEL_LIMIT = 8;
export const DEFAULT_GROUP_CHANNELS = ["general", "feedback", "issues", "prs", "discussions"];

// t, dm and g prefix the channels the server mints for threads, DMs and group DMs.
const SLUG = /^[a-z][a-z0-9-]{0,14}[a-z0-9]$/;
const RESERVED_SLUGS = new Set(["t", "dm", "g"]);
const CHANNEL = /^#[a-z][a-z0-9_-]{1,31}$/;
const CONTROL = /[\x00-\x1f\x7f]/;

export type GroupStatus = "pending" | "active" | "suspended";
export type GroupChannel = { channel: string; name: string; heading: string; link: string };
export type ChannelGroup = {
  slug: string; name: string; description: string; repo: string; iconUrl: string; website: string;
  // When the stored README was fetched, or 0 without one (group-readme.ts).
  readmeVersion: number;
  status: GroupStatus; sortOrder: number; channels: GroupChannel[];
};

type GroupRow = { slug: string; name: string; description: string; repo_full_name: string; icon_url: string; website: string; status: GroupStatus; sort_order: number };
type MemberRow = { channel: string; heading: string; link_url: string };

export function validGroupSlug(value: unknown): string | null {
  const slug = typeof value === "string" ? value.trim().toLowerCase() : "";
  return SLUG.test(slug) && !RESERVED_SLUGS.has(slug) ? slug : null;
}

// One line of plain text: no control characters, so nothing can start a second IRC command.
export function cleanLine(value: unknown, max: number): string | null {
  if (typeof value !== "string" || CONTROL.test(value)) return null;
  const text = value.trim();
  return text.length <= max ? text : null;
}

// "" clears the repository; anything else must be owner/repo or the repository's GitHub address.
export function cleanRepo(value: unknown): string | null {
  if (value === "" || value === undefined || value === null) return "";
  const repo = parseRepoInput(value);
  return repo ? repoLabel(repo) : null;
}

// One rule for every web address an admin types or GitHub hands over: a group's website and a
// channel's link. "" (or nothing) clears it; null means it is refused.
//   - "mcpvault.org" and "www.mcpvault.org/docs" get https:// in front.
//   - http:// is saved as https://. Links here are https only (the header link, the README card),
//     and nearly every site that answers on http answers on https too.
//   - Every other scheme is refused: javascript:, data:, vbscript:, file:, mailto:, ftp: and the rest.
//   - Also refused: spaces or control characters anywhere, a name and password in the address,
//     a host with no dot or one that is a bare number (an IP address), and anything over 200
//     characters once written out.
// The address is parsed with URL and written back from the parsed parts, never pieced together.
export function cleanLink(value: unknown): string | null {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string") return null;
  const typed = value.trim();
  if (!typed) return "";
  if (typed.length > 300 || /[\s\x00-\x1f\x7f\\]/.test(typed)) return null;
  let address = typed;
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(typed)?.[1]?.toLowerCase();
  if (/^https?:\/\//i.test(typed)) address = typed.replace(/^http:/i, "https:");
  // "example.com:8443/x" starts like a scheme but is a host and a port.
  else if (scheme && !/^[^/:@]+:\d{1,5}(?:[/?#]|$)/.test(typed)) return null;
  else if (typed.startsWith("/")) return null;
  else address = `https://${typed}`;
  let url: URL;
  try { url = new URL(address); } catch { return null; }
  if (url.protocol !== "https:" || url.username || url.password) return null;
  // A real site name: at least two labels, the last one letters. No "localhost", no IP address.
  if (!/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z][a-z0-9-]*[a-z0-9]$/i.test(url.hostname)) return null;
  const clean = url.pathname === "/" && !url.search && !url.hash ? url.origin : url.href;
  return clean.length <= 200 ? clean : null;
}

// "#halloy-general" for ("halloy", "general"), or null when the name cannot be a channel.
export function groupChannelName(slug: string, name: unknown): string | null {
  const short = typeof name === "string" ? name.trim().replace(/^#+/, "").toLowerCase() : "";
  const channel = `#${slug}-${short}`;
  return short && CHANNEL.test(channel) ? channel : null;
}

// What a channel shows when the admin has not written a heading: the synced channels point at
// their GitHub page, #general and #feedback at the repository. Other names get nothing.
export function defaultHeading(repo: string, name: string): { heading: string; link: string } {
  if (!repo) return { heading: "", link: "" };
  const url = `https://github.com/${repo}`;
  if (name === "issues") return { heading: `Issues from ${repo}, posted here as they change.`, link: `${url}/issues` };
  if (name === "prs") return { heading: `Pull requests from ${repo}, posted here as they change.`, link: `${url}/pulls` };
  if (name === "discussions") return { heading: `Discussions from ${repo}, posted here as they change.`, link: `${url}/discussions` };
  if (name === "general") return { heading: `General chat about ${repo}.`, link: url };
  if (name === "feedback") return { heading: `Ideas and questions about ${repo} that are not GitHub issues yet.`, link: url };
  return { heading: "", link: "" };
}

// The IRC topic carries the same line, with the link after it so ordinary IRC clients show both.
export function headingTopic(channel: GroupChannel): string {
  return [channel.heading, channel.link].filter(Boolean).join(" ");
}

function withChannels(row: GroupRow): ChannelGroup {
  const members = db.query("SELECT channel, heading, link_url FROM channel_group_members WHERE group_slug = ? ORDER BY sort_order, channel").all(row.slug) as MemberRow[];
  return {
    slug: row.slug, name: row.name, description: row.description, repo: row.repo_full_name,
    // Only this instance's own copy (group-icon.ts) is ever handed to a browser.
    iconUrl: row.icon_url.startsWith(`/api/groups/${row.slug}/icon`) ? row.icon_url : "", website: row.website,
    readmeVersion: (db.query("SELECT fetched_at FROM group_readmes WHERE slug = ? AND repo = ? COLLATE NOCASE").get(row.slug, row.repo_full_name) as { fetched_at: number } | null)?.fetched_at ?? 0,
    status: row.status, sortOrder: row.sort_order,
    channels: members.map((member) => {
      const name = member.channel.slice(row.slug.length + 2);
      const fallback = defaultHeading(row.repo_full_name, name);
      // A written heading stands alone: it never borrows the default's link.
      const written = !!member.heading || !!member.link_url;
      return { channel: member.channel, name, heading: written ? member.heading : fallback.heading, link: written ? member.link_url : fallback.link };
    }),
  };
}

const COLUMNS = "slug, name, description, repo_full_name, icon_url, website, status, sort_order";

export function channelGroups(status?: GroupStatus): ChannelGroup[] {
  const rows = (status
    ? db.query(`SELECT ${COLUMNS} FROM channel_groups WHERE status = ? ORDER BY sort_order, name COLLATE NOCASE`).all(status)
    : db.query(`SELECT ${COLUMNS} FROM channel_groups ORDER BY sort_order, name COLLATE NOCASE`).all()) as GroupRow[];
  return rows.map(withChannels);
}

export function channelGroup(slug: string): ChannelGroup | null {
  const row = db.query(`SELECT ${COLUMNS} FROM channel_groups WHERE slug = ?`).get(slug) as GroupRow | null;
  return row ? withChannels(row) : null;
}

export function groupOfChannel(channel: string): string | null {
  const row = db.query("SELECT group_slug FROM channel_group_members WHERE channel = ?").get(channel) as { group_slug: string } | null;
  return row?.group_slug ?? null;
}

// The channel a signed-out visitor may read on the group's public page: #<slug>-general of an
// active group, while it is still a public, unarchived channel. Nothing else in a group is
// readable signed out.
export function groupPreviewChannel(slug: string): string | null {
  const channel = `#${slug}-general`;
  const row = db.query(`SELECT 1 FROM channel_group_members m
    JOIN channel_groups g ON g.slug = m.group_slug AND g.status = 'active'
    JOIN channels c ON c.channel = m.channel AND c.visibility = 'workspace' AND c.archived_at IS NULL AND c.is_group = 0
    WHERE m.group_slug = ? AND m.channel = ?`).get(slug, channel);
  return row ? channel : null;
}

export function isGroupPreviewChannel(channel: string): boolean {
  const slug = groupOfChannel(channel);
  return !!slug && groupPreviewChannel(slug) === channel;
}

// People in at least one of the group's channels. Bots and agents are not counted.
export function groupMemberCount(slug: string): number {
  const row = db.query(`SELECT COUNT(DISTINCT m.nick COLLATE NOCASE) AS total FROM channel_group_members g
    JOIN channel_members m ON m.channel = g.channel
    JOIN accounts a ON a.nick = m.nick COLLATE NOCASE AND a.kind = 'human'
    WHERE g.group_slug = ?`).get(slug) as { total: number };
  return row.total;
}

export function createGroup(input: { slug: string; name: string; description: string; repo: string; website?: string; createdBy: string }): void {
  // An admin makes the group, so it needs no approval and starts active.
  db.query("INSERT INTO channel_groups (slug, name, description, repo_full_name, website, status, created_by, created_at) VALUES (?, ?, ?, ?, ?, 'active', ?, ?)")
    .run(input.slug, input.name, input.description, input.repo, input.website ?? "", input.createdBy, Date.now());
}

// A group a member asked for by connecting a GitHub repository. It starts pending, without
// channels, and activateGroup (routes/channel-groups.ts) makes it live in the same request. The
// GitHub id is the account that proved it administers the repository.
export function createPendingGroup(input: { slug: string; name: string; description: string; repo: string; iconUrl: string; githubId: string; githubLogin: string; createdBy: string }): void {
  db.query(`INSERT INTO channel_groups (slug, name, description, repo_full_name, icon_url, github_owner_id, github_login, status, created_by, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`)
    .run(input.slug, input.name, input.description, input.repo, input.iconUrl, input.githubId, input.githubLogin, input.createdBy, Date.now());
}

// Who connected the group, for admins only: the verified GitHub account and the member who asked.
export function groupOrigin(slug: string): { githubId: string; githubLogin: string; createdBy: string } {
  const row = db.query("SELECT github_owner_id, github_login, created_by FROM channel_groups WHERE slug = ?").get(slug) as { github_owner_id: string; github_login: string; created_by: string } | null;
  return { githubId: row?.github_owner_id ?? "", githubLogin: row?.github_login ?? "", createdBy: row?.created_by ?? "" };
}

// Who runs a live group's five channels: the member who connected it, and any admin.
export function canManageGroup(slug: string, account: { id: string; role: string }): boolean {
  return account.role === "admin" || (!!account.id && groupOrigin(slug).createdBy === account.id);
}

export function groupByRepo(repo: string): ChannelGroup | null {
  const row = db.query(`SELECT ${COLUMNS} FROM channel_groups WHERE repo_full_name = ? COLLATE NOCASE AND repo_full_name <> ''`).get(repo) as GroupRow | null;
  return row ? withChannels(row) : null;
}

export function groupsOfGithubUser(githubId: string): number {
  return (db.query("SELECT COUNT(*) AS total FROM channel_groups WHERE github_owner_id = ? AND github_owner_id <> ''").get(githubId) as { total: number }).total;
}

export function isBlocked(kind: "repo" | "github_user", value: string): boolean {
  return !!value && !!db.query("SELECT 1 FROM group_blocklist WHERE kind = ? AND value = ?").get(kind, value.toLowerCase());
}

// Bars the group's repository and the GitHub account that connected it from connecting again.
export function blockGroupOrigin(slug: string): void {
  const group = channelGroup(slug);
  const { githubId } = groupOrigin(slug);
  const add = db.query("INSERT INTO group_blocklist (kind, value, created_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING");
  if (group?.repo) add.run("repo", group.repo.toLowerCase(), Date.now());
  if (githubId) add.run("github_user", githubId, Date.now());
}

export function updateGroup(slug: string, patch: { name?: string; description?: string; repo?: string; website?: string; status?: GroupStatus }): void {
  const current = db.query("SELECT name, description, repo_full_name, website, status FROM channel_groups WHERE slug = ?").get(slug) as { name: string; description: string; repo_full_name: string; website: string; status: string };
  db.query("UPDATE channel_groups SET name = ?, description = ?, repo_full_name = ?, website = ?, status = ? WHERE slug = ?")
    .run(patch.name ?? current.name, patch.description ?? current.description, patch.repo ?? current.repo_full_name, patch.website ?? current.website, patch.status ?? current.status, slug);
}

export const DESCRIPTION_MAX = 200;

// Text from GitHub as a description: one line, no control characters, cut to fit.
export function descriptionFrom(value: unknown): string {
  const text = typeof value === "string" ? value.replace(/[\x00-\x1f\x7f]+/g, " ").replace(/\s+/g, " ").trim() : "";
  return text.length > DESCRIPTION_MAX ? `${text.slice(0, DESCRIPTION_MAX - 1).trimEnd()}…` : text;
}

// A description from GitHub lands only where there is none. What an admin wrote is never replaced.
export function fillGroupDescription(slug: string, text: string): void {
  const description = descriptionFrom(text);
  if (description) db.query("UPDATE channel_groups SET description = ? WHERE slug = ? AND description = ''").run(description, slug);
}

// The repository's homepage becomes the group's website when it has none yet. An admin's own
// choice, including one they typed over the homepage, is never replaced.
export function fillGroupWebsite(slug: string, homepage: string): void {
  const website = cleanLink(homepage);
  if (website) db.query("UPDATE channel_groups SET website = ? WHERE slug = ? AND website = ''").run(website, slug);
}

// The group's own rows: its channel list, icon and README. Its channels are deleted first, by
// the route, through channel-delete.ts; this never deletes a channel.
export function deleteGroup(slug: string): void {
  db.transaction(() => {
    db.query("DELETE FROM channel_group_members WHERE group_slug = ?").run(slug);
    db.query("DELETE FROM channel_groups WHERE slug = ?").run(slug);
    db.query("DELETE FROM uploads WHERE channel = ?").run(`group-icon:${slug}`);
    db.query("DELETE FROM group_readmes WHERE slug = ?").run(slug);
  })();
}

export function addGroupChannel(slug: string, channel: string): void {
  const last = db.query("SELECT COALESCE(MAX(sort_order), -1) AS last FROM channel_group_members WHERE group_slug = ?").get(slug) as { last: number };
  db.query("INSERT INTO channel_group_members (group_slug, channel, sort_order) VALUES (?, ?, ?)").run(slug, channel, last.last + 1);
}

export function setGroupChannelHeading(slug: string, channel: string, heading: string, link: string): void {
  db.query("UPDATE channel_group_members SET heading = ?, link_url = ? WHERE group_slug = ? AND channel = ?").run(heading, link, slug, channel);
}

export function removeGroupChannel(slug: string, channel: string): boolean {
  return db.query("DELETE FROM channel_group_members WHERE group_slug = ? AND channel = ?").run(slug, channel).changes > 0;
}
