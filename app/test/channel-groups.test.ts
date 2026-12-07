import "./fixture.ts";

import { createHash } from "node:crypto";
import { beforeEach, describe, expect, mock, test } from "bun:test";

// Channel groups: Ergo is stubbed. Channel creation and topics are recorded, so this proves the
// gates, the grouping rows, the default headings and join/leave, not provisioning through Ergo.
const created: string[] = [];
const topics: Record<string, string> = {};
const grants = await import("../src/grants.ts");
mock.module("../src/grants.ts", () => ({
  ...grants,
  createChannel: async (channel: string, _owner: string, visibility: string) => { created.push(`${channel} ${visibility}`); },
  setChannelTopic: async (channel: string, topic: string) => { topics[channel] = topic; },
  makeChannelSecret: async () => {},
  unregisterChannel: async () => {}, purgeChannelHistory: async (channel: string) => ({ channel, scanned: 0, deleted: 0, failed: 0, skipped: 0, partial: false }),
  // The public page's preview reads through the oper; reaching it at all proves the gate let the room through.
  operClient: async () => { throw new Error("no reader in tests"); },
}));
const adminOps = await import("../src/admin-ops.ts");
mock.module("../src/admin-ops.ts", () => ({ ...adminOps, opAdmins: async () => {} }));

process.env.IRC_CHANNEL = "#lobby";
const { db } = await import("../src/db.ts");
const { app } = await import("../src/server.ts");
const { makeProject } = await import("./project-fixture.ts");
const { deleteChannelTree } = await import("../src/rooms.ts");
const groups = await import("../src/channel-groups.ts");
const { peekable } = await import("../src/peek.ts");

const ORIGIN = "https://app.example.test";
const sha = (value: string) => createHash("sha256").update(value).digest("hex");
db.query("INSERT OR IGNORE INTO accounts (nick, email, role, kind, verified_at, created_at) VALUES ('ada', 'ada@example.com', 'member', 'human', 1, 1)").run();
db.query("INSERT OR IGNORE INTO accounts (nick, email, role, kind, owner, verified_at, created_at) VALUES ('ada-agent', 'ada-agent@example.com', 'member', 'agent', 'ada', 1, 1)").run();
db.query("INSERT OR IGNORE INTO sessions (token_hash, nick, created_at) VALUES (?, 'bitbonsai', ?)").run(sha("admin-session"), Date.now());
db.query("INSERT OR IGNORE INTO sessions (token_hash, nick, created_at) VALUES (?, 'ada', ?)").run(sha("member-session"), Date.now());
db.query("INSERT OR IGNORE INTO sessions (token_hash, nick, created_at) VALUES (?, 'ada-agent', ?)").run(sha("agent-session"), Date.now());

const headers = (token: string, header = "X-Slirc-Admin") => ({ Cookie: `slirc_session=${token}`, Origin: ORIGIN, "Content-Type": "application/json", [header]: "1" });
const call = (method: string, path: string, body?: unknown, token = "admin-session", header = "X-Slirc-Admin") =>
  app.request(path, { method, headers: headers(token, header), body: body === undefined ? undefined : JSON.stringify(body) });
const member = (method: string, path: string, token = "member-session") => call(method, path, {}, token, "X-Slirc-Groups");
const membersOf = (nick: string) => (db.query("SELECT channel FROM channel_members WHERE nick = ? ORDER BY channel").all(nick) as { channel: string }[]).map((row) => row.channel);
const me = async (token = "member-session") => await (await app.request("/auth/me", { headers: { Cookie: `slirc_session=${token}` } })).json() as any;

const halloy = async () => { await makeProject({ description: "An IRC client" }); return groups.channelGroup("halloy")!; };

beforeEach(() => {
  created.length = 0;
  for (const key of Object.keys(topics)) delete topics[key];
  db.exec("DELETE FROM channel_group_members; DELETE FROM channel_groups; DELETE FROM channels; DELETE FROM channel_members; DELETE FROM threads");
});

describe("validation helpers", () => {
  test("slugs, links and default headings", () => {
    expect(groups.validGroupSlug("Halloy")).toBe("halloy");
    for (const bad of ["t", "dm", "g", "a", "-ab", "ab-", "has space", "x".repeat(17), 7]) expect(groups.validGroupSlug(bad)).toBeNull();
    expect(groups.cleanLink("https://example.com/x")).toBe("https://example.com/x");
    for (const bad of ["javascript:alert(1)", "https://example.com/a b", "nope"]) expect(groups.cleanLink(bad)).toBeNull();
    expect(groups.cleanLine("two\nlines", 50)).toBeNull();
    expect(groups.defaultHeading("o/r", "issues")).toEqual({ heading: "Issues from o/r, posted here as they change.", link: "https://github.com/o/r/issues" });
    expect(groups.defaultHeading("o/r", "prs").link).toBe("https://github.com/o/r/pulls");
    expect(groups.defaultHeading("o/r", "discussions").link).toBe("https://github.com/o/r/discussions");
    expect(groups.defaultHeading("o/r", "releases")).toEqual({ heading: "Releases from o/r, posted here as they are published.", link: "https://github.com/o/r/releases" });
    expect(groups.defaultHeading("o/r", "general").link).toBe("https://github.com/o/r");
    expect(groups.defaultHeading("o/r", "feedback").link).toBe("https://github.com/o/r");
    expect(groups.defaultHeading("o/r", "dev")).toEqual({ heading: "", link: "" });
    expect(groups.defaultHeading("", "issues")).toEqual({ heading: "", link: "" });
  });
});

describe("admin", () => {
  test("only an admin with the same-origin header manages groups", async () => {
    expect((await app.request("/api/admin/groups")).status).toBe(401);
    expect((await call("GET", "/api/admin/groups", undefined, "member-session")).status).toBe(403);
    await halloy();
    for (const [method, path] of [["PATCH", "/api/admin/groups/halloy"], ["DELETE", "/api/admin/groups/halloy"]]) {
      expect((await call(method, path, { status: "suspended" }, "member-session")).status).toBe(403);
      expect((await call(method, path, { status: "suspended" }, "admin-session", "X-Slirc-Other")).status).toBe(403);
    }
    expect(groups.channelGroup("halloy")).toMatchObject({ status: "active" });
    expect(groups.channelGroup("halloy")!.channels).toHaveLength(6);
  });

  test("a live project has six public channels with default headings and topics", async () => {
    const group = await halloy();
    expect(group.channels.map((item) => item.channel)).toEqual(["#halloy-general", "#halloy-feedback", "#halloy-issues", "#halloy-prs", "#halloy-discussions", "#halloy-releases"]);
    expect(created).toEqual(group.channels.map((item) => `${item.channel} workspace`));
    const visibility = db.query("SELECT DISTINCT visibility FROM channels").all() as { visibility: string }[];
    expect(visibility).toEqual([{ visibility: "workspace" }]);
    expect(group.channels.find((item) => item.name === "issues")).toMatchObject({ heading: "Issues from squidowl/halloy, posted here as they change.", link: "https://github.com/squidowl/halloy/issues" });
    expect(topics["#halloy-issues"]).toBe("Issues from squidowl/halloy, posted here as they change. https://github.com/squidowl/halloy/issues");
    expect((db.query("SELECT topic FROM channels WHERE channel = '#halloy-prs'").get() as any).topic).toContain("https://github.com/squidowl/halloy/pulls");
    expect((await call("PATCH", "/api/admin/groups/halloy", { name: "Renamed" })).status).toBe(400);
  });

  test("a channel in a group cannot go private or be renamed", async () => {
    await halloy();
    const patch = (body: unknown) => app.request("/api/channels/halloy-general", { method: "PATCH", headers: headers("admin-session"), body: JSON.stringify(body) });
    expect((await patch({ action: "secret" })).status).toBe(409);
    expect((await patch({ action: "rename", name: "elsewhere" })).status).toBe(409);
    expect((db.query("SELECT visibility FROM channels WHERE channel = '#halloy-general'").get() as any).visibility).toBe("workspace");
  });

  // Deleting a group, with its channels, has its own file: group-delete.test.ts.
  test("a deleted channel leaves its group", async () => {
    await halloy();
    await deleteChannelTree("#halloy-prs", async () => {});
    expect(groups.channelGroup("halloy")!.channels.map((item) => item.name)).toEqual(["general", "feedback", "issues", "discussions", "releases"]);
    expect((await call("DELETE", "/api/admin/groups/nope")).status).toBe(404);
  });
});

describe("public group page", () => {
  test("an active group has a page; all its public channels can be read signed out", async () => {
    await halloy();
    db.query("INSERT INTO channels (channel, owner, visibility, created_at) VALUES ('#team', 'ada', 'workspace', 1)").run();
    const direct = await app.request("/g/halloy");
    expect(direct.status).toBe(302);
    expect(direct.headers.get("location")).toBe("/#halloy-general");
    expect((await app.request("/g/Halloy")).status).toBe(302);
    expect((await app.request("/g/nope")).status).toBe(404);

    const response = await app.request("/api/groups/halloy/public");
    expect(response.status).toBe(200);
    const { group } = await response.json() as any;
    expect(Object.keys(group).sort()).toEqual(["channels", "description", "iconUrl", "name", "preview", "readmeVersion", "repo", "slug", "website"]);
    expect(group).toMatchObject({ slug: "halloy", name: "Halloy", description: "An IRC client", repo: "squidowl/halloy", preview: "#halloy-general" });
    expect(group.channels.map((item: any) => item.name)).toEqual(["general", "feedback", "issues", "prs", "discussions", "releases"]);
    expect(group.channels[2]).toEqual({ channel: "#halloy-issues", name: "issues", heading: "Issues from squidowl/halloy, posted here as they change.", link: "https://github.com/squidowl/halloy/issues" });

    for (const channel of ["#halloy-general", "#halloy-feedback", "#halloy-issues", "#halloy-prs", "#halloy-discussions", "#halloy-releases"]) expect(peekable(channel)).toBe(true);
    for (const channel of ["#team", "#lobby"]) expect(peekable(channel)).toBe(false);
    // 503 is the stubbed reader failing: the request got past the gate. Non-group rooms never reach it.
    expect((await app.request("/api/peek/halloy-general")).status).toBe(503);
    expect((await app.request("/api/peek/halloy-issues")).status).toBe(503);
    expect((await app.request("/api/peek/halloy-feedback")).status).toBe(503);
    expect((await app.request("/api/peek/team")).status).toBe(404);
  });

  test("suspended, private or archived channels are not readable", async () => {
    await halloy();
    db.query("UPDATE channels SET archived_at = 1 WHERE channel = '#halloy-general'").run();
    expect(peekable("#halloy-general")).toBe(false);
    expect(peekable("#halloy-feedback")).toBe(true);
    const withArchived = ((await (await app.request("/api/groups/halloy/public")).json()) as any).group;
    expect(withArchived.preview).toBe("#halloy-feedback");
    expect(withArchived.channels.map((item: any) => item.name)).toEqual(["feedback", "issues", "prs", "discussions", "releases"]);
    db.query("UPDATE channels SET archived_at = 1").run();
    expect(((await (await app.request("/api/groups/halloy/public")).json()) as any).group.preview).toBeNull();
    db.query("UPDATE channels SET archived_at = NULL, visibility = 'secret' WHERE channel = '#halloy-general'").run();
    expect(peekable("#halloy-general")).toBe(false);
    db.query("UPDATE channels SET archived_at = NULL, visibility = 'workspace'").run();
    expect(peekable("#halloy-general")).toBe(true);

    await call("PATCH", "/api/admin/groups/halloy", { status: "suspended" });
    expect((await app.request("/g/halloy")).status).toBe(404);
    expect((await app.request("/api/groups/halloy/public")).status).toBe(404);
    expect((await app.request("/api/peek/halloy-general")).status).toBe(404);
    expect((await app.request("/api/peek/halloy-issues")).status).toBe(404);
    // Removing #general from the group ends its preview too, while other group channels stay readable.
    await call("PATCH", "/api/admin/groups/halloy", { status: "active" });
    await call("PUT", "/api/groups/halloy/channels/general", { on: false }, "admin-session", "X-Slirc-Groups");
    expect((await app.request("/api/peek/halloy-general")).status).toBe(404);
    expect((await app.request("/api/peek/halloy-feedback")).status).toBe(503);
  });
});

describe("join and leave", () => {
  test("a member joins every channel at once, then leaves them all", async () => {
    await halloy();
    db.query("UPDATE channels SET archived_at = 1 WHERE channel = '#halloy-discussions'").run();
    expect((await app.request("/api/groups/halloy/join", { method: "POST" })).status).toBe(401);
    expect((await call("POST", "/api/groups/halloy/join", {}, "member-session", "X-Slirc-Other")).status).toBe(403);
    expect((await member("POST", "/api/groups/halloy/join", "agent-session")).status).toBe(403);
    expect((await member("POST", "/api/groups/nope/join")).status).toBe(404);

    let response = await member("POST", "/api/groups/halloy/join");
    expect(response.status).toBe(200);
    const joined = ["#halloy-feedback", "#halloy-general", "#halloy-issues", "#halloy-prs", "#halloy-releases"];
    expect(((await response.json()) as any).channels.sort()).toEqual(joined);
    expect(membersOf("ada")).toEqual(joined);

    const mine = await me();
    expect(mine.channelGroups).toHaveLength(1);
    expect(mine.channelGroups[0]).toMatchObject({ slug: "halloy", name: "Halloy", repo: "squidowl/halloy", memberCount: 2 });
    expect(mine.channels).toEqual(expect.arrayContaining(joined));

    response = await member("DELETE", "/api/groups/halloy/membership");
    expect(response.status).toBe(200);
    expect(((await response.json()) as any).channels.sort()).toEqual(joined);
    expect(membersOf("ada")).toEqual([]);
    expect((await me()).channelGroups[0].memberCount).toBe(1);
  });

  test("a suspended group is hidden and cannot be joined", async () => {
    await halloy();
    expect((await call("PATCH", "/api/admin/groups/halloy", { status: "pending" })).status).toBe(400);
    expect((await call("PATCH", "/api/admin/groups/halloy", { status: "suspended" })).status).toBe(200);
    expect((await me()).channelGroups).toEqual([]);
    expect((await member("POST", "/api/groups/halloy/join")).status).toBe(404);
    expect(membersOf("ada")).toEqual([]);
    expect(((await (await call("GET", "/api/admin/groups")).json()) as any).groups[0].status).toBe("suspended");
    expect((await call("PATCH", "/api/admin/groups/halloy", { status: "active" })).status).toBe(200);
    expect((await member("POST", "/api/groups/halloy/join")).status).toBe(200);
  });
});
