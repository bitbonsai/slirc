import "./fixture.ts";

import { createHash } from "node:crypto";
import { beforeEach, expect, mock, test } from "bun:test";

// Deleting a channel group deletes its channels. Ergo is stubbed: unregistering and the history
// purge are recorded, so this proves which channels go, in what order, through the same path as
// an admin's Delete channel, and what stays when one fails. It does not prove Ergo's side.
const unregistered: string[] = [];
const purged: string[] = [];
let failOn = "";
const grants = await import("../src/grants.ts");
mock.module("../src/grants.ts", () => ({
  ...grants,
  createChannel: async () => {},
  setChannelTopic: async () => {},
  unregisterChannel: async (channel: string) => { if (channel === failOn) throw new Error("ChanServ did not answer"); unregistered.push(channel); },
  purgeChannelHistory: async (channel: string) => { purged.push(channel); return { channel, scanned: 0, deleted: 0, failed: 0, skipped: 0, partial: false }; },
}));
const adminOps = await import("../src/admin-ops.ts");
mock.module("../src/admin-ops.ts", () => ({ ...adminOps, opAdmins: async () => {} }));
const events: { nick: string; channel: string; deleted?: boolean }[] = [];
const live = await import("../src/live.ts");
mock.module("../src/live.ts", () => ({
  ...live,
  channelsChanged: (channel: string, nicks: Iterable<string>, _member: boolean, extra: { deleted?: true } = {}) => { for (const nick of new Set(nicks)) events.push({ nick, channel, deleted: extra.deleted }); },
}));

process.env.IRC_CHANNEL = "#lobby";
const { db } = await import("../src/db.ts");
const { app } = await import("../src/server.ts");
// GitHub is never asked from this file: the routes get a fetch that is always offline.
(await import("../src/routes/channel-groups.ts")).setGroupGithubFetch((async () => { throw new Error("offline"); }) as never);
const groups = await import("../src/channel-groups.ts");
const { setGroupIconRefresher, setGroupReadmeRefresher } = await import("../src/routes/channel-groups.ts");

const sha = (value: string) => createHash("sha256").update(value).digest("hex");
db.query("INSERT OR IGNORE INTO accounts (nick, email, role, kind, verified_at, created_at) VALUES ('ada', 'ada@example.com', 'member', 'human', 1, 1)").run();
db.query("INSERT OR IGNORE INTO sessions (token_hash, nick, created_at) VALUES (?, 'bitbonsai', ?)").run(sha("admin-session"), Date.now());
db.query("INSERT OR IGNORE INTO sessions (token_hash, nick, created_at) VALUES (?, 'ada', ?)").run(sha("ada-session"), Date.now());
const headers = (token = "admin-session") => ({ Cookie: `slirc_session=${token}`, Origin: "https://app.example.test", "Content-Type": "application/json", "X-Slirc-Admin": "1" });
const call = (method: string, path: string, body: unknown = {}, token?: string) => app.request(path, { method, headers: headers(token), body: JSON.stringify(body) });
const channels = () => (db.query("SELECT channel FROM channels ORDER BY channel").all() as { channel: string }[]).map((row) => row.channel);
const FIVE = ["#halloy-general", "#halloy-feedback", "#halloy-issues", "#halloy-prs", "#halloy-discussions"];

async function halloy() {
  expect((await call("POST", "/api/admin/groups", { slug: "halloy", name: "Halloy", repo: "squidowl/halloy" })).status).toBe(201);
  // Things a channel carries, to see that they go with it.
  db.query("INSERT INTO channel_members (channel, nick) VALUES ('#halloy-general', 'ada') ON CONFLICT DO NOTHING").run();
  db.query("INSERT INTO channels (channel, owner, visibility, created_at) VALUES ('#t-halloy1', 'ada', 'workspace', 1)").run();
  db.query("INSERT INTO threads (channel, parent, root, title, url, created_by, created_at, last_activity) VALUES ('#t-halloy1', '#halloy-general', 'm1', 'A thread', '', 'ada', 1, 1)").run();
  db.query("INSERT INTO uploads (id, nick, channel, kind, mime, data, created_at) VALUES ('upHalloy', 'ada', '#halloy-general', 'image', 'image/png', ?, 1)").run(new Uint8Array([1]));
  db.query("INSERT INTO uploads (id, nick, channel, kind, mime, data, created_at) VALUES ('group-icon-halloy', '', 'group-icon:halloy', 'group-icon', 'image/webp', ?, 1)").run(new Uint8Array([2]));
  db.query("INSERT INTO group_readmes (slug, repo, markdown, html, preview_html, more, fetched_at) VALUES ('halloy', 'squidowl/halloy', '# x', '<h3>x</h3>', '<h3>x</h3>', 0, 1)").run();
  db.query("INSERT INTO project_repos (channel, repo_owner, repo_name, creator_nick, webhook_secret, created_at) VALUES ('#halloy-issues', 'squidowl', 'halloy', 'ada', 's', 'now')").run();
  db.query("INSERT INTO webhooks (id, channel, label, secret_hash, created_by, created_at) VALUES ('hook1', '#halloy-prs', 'CI', 'h', 'x', 1)").run();
}

beforeEach(() => {
  setGroupIconRefresher(async () => false);
  setGroupReadmeRefresher(async () => false);
  unregistered.length = 0; purged.length = 0; events.length = 0; failOn = "";
  db.exec("DELETE FROM channel_group_members; DELETE FROM channel_groups; DELETE FROM channels; DELETE FROM channel_members; DELETE FROM threads; DELETE FROM uploads; DELETE FROM group_readmes; DELETE FROM project_repos; DELETE FROM webhooks; DELETE FROM group_blocklist");
});

test("deleting an active group deletes its channels, the way one channel is deleted, and then the group", async () => {
  await halloy();
  // Same letters, not this group's: a channel that is not listed, and a look-alike group.
  for (const name of ["#halloy-extra", "#halloyx-general", "#halloy", "#lobby"]) db.query("INSERT INTO channels (channel, owner, visibility, created_at) VALUES (?, 'ada', 'workspace', 1)").run(name);
  db.query("INSERT INTO channel_members (channel, nick) VALUES ('#halloy-extra', 'ada')").run();

  expect((await call("DELETE", "/api/admin/groups/halloy", {}, "ada-session")).status).toBe(403);
  expect(unregistered).toEqual([]);

  expect((await call("DELETE", "/api/admin/groups/halloy")).status).toBe(204);
  // Each channel's thread goes before it, history is purged before the room is unregistered,
  // and only the five listed channels (and that thread) are touched.
  expect(unregistered).toEqual(["#t-halloy1", ...FIVE]);
  expect(purged).toEqual(["#t-halloy1", ...FIVE]);
  expect(channels()).toEqual(["#halloy", "#halloy-extra", "#halloyx-general", "#lobby"]);
  expect(db.query("SELECT channel FROM channel_members ORDER BY channel").all()).toEqual([{ channel: "#halloy-extra" }]);
  expect(groups.channelGroup("halloy")).toBeNull();
  for (const table of ["channel_group_members", "threads", "uploads", "group_readmes", "project_repos", "webhooks"]) expect(db.query(`SELECT COUNT(*) AS n FROM ${table}`).get()).toEqual({ n: 0 });
  // Members' open pages are told each channel is gone, as for a single delete.
  expect(events.filter((event) => event.deleted && event.nick === "ada").map((event) => event.channel)).toEqual(["#halloy-general"]);
  expect(events.filter((event) => event.deleted && event.nick === "bitbonsai").map((event) => event.channel)).toEqual(FIVE);
  expect((await call("DELETE", "/api/admin/groups/halloy")).status).toBe(404);
});

test("a failure on the second channel stops there: the group stays with what is left", async () => {
  await halloy();
  failOn = "#halloy-feedback";
  const response = await call("DELETE", "/api/admin/groups/halloy");
  expect(response.status).toBe(409);
  const body = await response.json() as any;
  expect(body.channel).toBe("#halloy-feedback");
  expect(body.error).toBe("Could not delete #halloy-feedback: ChanServ did not answer. The project still has the channels that are left. Try again.");
  expect(body.group.channels.map((item: any) => item.channel)).toEqual(FIVE.slice(1));
  // The first channel is gone; the failed one and those after it are untouched, and so is the group.
  expect(unregistered).toEqual(["#t-halloy1", "#halloy-general"]);
  expect(channels()).toEqual(FIVE.slice(1).sort());
  expect(groups.channelGroup("halloy")).toMatchObject({ status: "active" });
  expect(db.query("SELECT COUNT(*) AS n FROM group_readmes").get()).toEqual({ n: 1 });
  expect(db.query("SELECT COUNT(*) AS n FROM uploads WHERE kind = 'group-icon'").get()).toEqual({ n: 1 });

  // Trying again finishes the job.
  failOn = "";
  expect((await call("DELETE", "/api/admin/groups/halloy")).status).toBe(204);
  expect(channels()).toEqual([]);
  expect(groups.channelGroup("halloy")).toBeNull();
});

test("a channel that may not be deleted, or whose name is not the group's, stops it before anything goes", async () => {
  await halloy();
  // A row that names a channel outside the group's own names is never acted on.
  db.query("INSERT INTO channels (channel, owner, visibility, created_at) VALUES ('#lobby', 'ada', 'workspace', 1)").run();
  db.query("UPDATE channel_group_members SET channel = '#lobby', sort_order = -1 WHERE channel = '#halloy-general'").run();
  const response = await call("DELETE", "/api/admin/groups/halloy");
  expect(response.status).toBe(409);
  expect(((await response.json()) as any).error).toContain("Could not delete #lobby: it is not one of this project's channel names.");
  expect(unregistered).toEqual([]);
  expect(channels()).toContain("#lobby");
  expect(groups.channelGroup("halloy")).not.toBeNull();
});

test("a row for a channel that is already gone is tidied away, and the rest still go", async () => {
  await halloy();
  db.query("DELETE FROM channels WHERE channel = '#halloy-prs'").run();
  expect((await call("DELETE", "/api/admin/groups/halloy")).status).toBe(204);
  expect(unregistered).not.toContain("#halloy-prs");
  expect(channels()).toEqual([]);
});

test("rejecting a pending request deletes no channel", async () => {
  groups.createPendingGroup({ slug: "halloy", name: "Halloy", description: "", repo: "squidowl/halloy", iconUrl: "", intro: "", githubId: "42", githubLogin: "casper", createdBy: "x" });
  db.query("INSERT INTO channels (channel, owner, visibility, created_at) VALUES ('#halloy-general', 'ada', 'workspace', 1)").run();
  expect((await call("DELETE", "/api/admin/groups/halloy", { block: true })).status).toBe(204);
  expect(unregistered).toEqual([]);
  expect(channels()).toEqual(["#halloy-general"]);
  expect(groups.channelGroup("halloy")).toBeNull();
  expect(db.query("SELECT kind FROM group_blocklist ORDER BY kind").all()).toEqual([{ kind: "github_user" }, { kind: "repo" }]);
});

test("suspending deletes nothing, and removing one channel from a group keeps the channel", async () => {
  await halloy();
  expect((await call("PATCH", "/api/admin/groups/halloy", { status: "suspended" })).status).toBe(200);
  expect((await call("DELETE", "/api/admin/groups/halloy/channels/halloy-prs")).status).toBe(200);
  expect(unregistered).toEqual([]);
  expect(channels()).toEqual([...FIVE, "#t-halloy1"].sort());
  // The removed channel is an ordinary channel now, so deleting the suspended group leaves it.
  expect((await call("DELETE", "/api/admin/groups/halloy")).status).toBe(204);
  expect(channels()).toEqual(["#halloy-prs"]);
});

test("the dialog says what goes, and Cancel is where focus starts", async () => {
  const shell = await Bun.file(new URL("../public/index.html", import.meta.url)).text();
  const start = shell.indexOf('aria-labelledby="admin-group-remove-title"');
  const dialog = shell.slice(shell.lastIndexOf("<dialog", start), shell.indexOf("</dialog>", start));
  expect(dialog).toContain("' and every message in them. It cannot be undone.'");
  expect(dialog).toContain("To keep a copy, cancel and use Export in the project's menu first.");
  expect(dialog).not.toContain("stay as ordinary channels");
  expect(dialog).not.toContain("—");
  expect(dialog).toMatch(/<button type="button" class="btn-secondary" autofocus [^>]*>Cancel<\/button>/);
});
