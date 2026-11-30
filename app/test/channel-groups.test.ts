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
// GitHub is never asked from this file: the routes get a fetch that is always offline.
(await import("../src/routes/channel-groups.ts")).setGroupGithubFetch((async () => { throw new Error("offline"); }) as never);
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

async function halloy(repo = "squidowl/halloy") {
  const response = await call("POST", "/api/admin/groups", { slug: "halloy", name: "Halloy", description: "An IRC client", repo });
  expect(response.status).toBe(201);
  return (await response.json() as any).group;
}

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
    // The whole address rule is in group-autofill.test.ts.
    for (const bad of ["javascript:alert(1)", "https://example.com/a b", "nope"]) expect(groups.cleanLink(bad)).toBeNull();
    expect(groups.cleanLine("two\nlines", 50)).toBeNull();
    expect(groups.defaultHeading("o/r", "issues")).toEqual({ heading: "Issues from o/r, posted here as they change.", link: "https://github.com/o/r/issues" });
    expect(groups.defaultHeading("o/r", "prs").link).toBe("https://github.com/o/r/pulls");
    expect(groups.defaultHeading("o/r", "discussions").link).toBe("https://github.com/o/r/discussions");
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
    expect((await call("POST", "/api/admin/groups", { slug: "halloy", name: "Halloy" }, "member-session")).status).toBe(403);
    expect((await call("POST", "/api/admin/groups", { slug: "halloy", name: "Halloy" }, "admin-session", "X-Slirc-Other")).status).toBe(403);
    await halloy();
    for (const [method, path] of [["PATCH", "/api/admin/groups/halloy"], ["DELETE", "/api/admin/groups/halloy"], ["POST", "/api/admin/groups/halloy/channels"],
      ["PATCH", "/api/admin/groups/halloy/channels/halloy-general"], ["DELETE", "/api/admin/groups/halloy/channels/halloy-general"]]) {
      expect((await call(method, path, { name: "x" }, "member-session")).status).toBe(403);
    }
    expect(groups.channelGroup("halloy")!.channels).toHaveLength(5);
  });

  test("create makes five public channels with default headings and topics", async () => {
    const group = await halloy();
    expect(group.status).toBe("active");
    expect(group.channels.map((item: any) => item.channel)).toEqual(["#halloy-general", "#halloy-feedback", "#halloy-issues", "#halloy-prs", "#halloy-discussions"]);
    expect(created).toEqual(group.channels.map((item: any) => `${item.channel} workspace`));
    const visibility = db.query("SELECT DISTINCT visibility FROM channels").all() as { visibility: string }[];
    expect(visibility).toEqual([{ visibility: "workspace" }]);
    const issues = group.channels.find((item: any) => item.name === "issues");
    expect(issues).toMatchObject({ heading: "Issues from squidowl/halloy, posted here as they change.", link: "https://github.com/squidowl/halloy/issues" });
    expect(topics["#halloy-issues"]).toBe("Issues from squidowl/halloy, posted here as they change. https://github.com/squidowl/halloy/issues");
    expect((db.query("SELECT topic FROM channels WHERE channel = '#halloy-prs'").get() as any).topic).toContain("https://github.com/squidowl/halloy/pulls");
    expect((await call("POST", "/api/admin/groups", { slug: "halloy", name: "Again" })).status).toBe(409);
  });

  test("bad input is refused before anything is made", async () => {
    for (const body of [{ slug: "dm", name: "X" }, { slug: "ok", name: "" }, { slug: "ok", name: "X", repo: "not a repo" }, { slug: "ok", name: "X", description: "a\nb" }]) {
      expect((await call("POST", "/api/admin/groups", body)).status).toBe(400);
    }
    expect(created).toEqual([]);
    expect(groups.channelGroups()).toEqual([]);
  });

  test("edit, custom heading, and a repo change refresh the defaults", async () => {
    await halloy();
    let response = await call("PATCH", "/api/admin/groups/halloy/channels/halloy-general", { heading: "Say hi", link: "https://example.com/halloy" });
    expect(response.status).toBe(200);
    expect(topics["#halloy-general"]).toBe("Say hi https://example.com/halloy");
    expect((await call("PATCH", "/api/admin/groups/halloy/channels/halloy-general", { heading: "x", link: "javascript:alert(1)" })).status).toBe(400);
    expect((await call("PATCH", "/api/admin/groups/halloy/channels/lobby", { heading: "x" })).status).toBe(404);

    response = await call("PATCH", "/api/admin/groups/halloy", { name: "Halloy 2", repo: "other/repo" });
    const group = (await response.json() as any).group;
    expect(group.name).toBe("Halloy 2");
    expect(group.channels.find((item: any) => item.name === "general")).toMatchObject({ heading: "Say hi", link: "https://example.com/halloy" });
    expect(topics["#halloy-issues"]).toContain("other/repo");

    // Clearing both fields goes back to the default.
    response = await call("PATCH", "/api/admin/groups/halloy/channels/halloy-general", { heading: "", link: "" });
    expect((await response.json() as any).group.channels[0].link).toBe("https://github.com/other/repo");
  });

  test("add and remove channels: public only, prefixed, capped", async () => {
    await halloy();
    db.query("INSERT INTO channels (channel, owner, visibility, created_at) VALUES ('#halloy-secret', 'ada', 'secret', 1)").run();
    db.query("INSERT INTO channels (channel, owner, visibility, created_at) VALUES ('#halloy-old', 'ada', 'workspace', 1)").run();
    expect((await call("POST", "/api/admin/groups/halloy/channels", { name: "secret" })).status).toBe(400);
    expect((await call("POST", "/api/admin/groups/halloy/channels", { name: "bad name" })).status).toBe(400);
    expect((await call("POST", "/api/admin/groups/halloy/channels", { name: "general" })).status).toBe(409);
    created.length = 0;
    // An existing public channel is taken as it is; a new name is created.
    expect((await call("POST", "/api/admin/groups/halloy/channels", { name: "old" })).status).toBe(201);
    expect(created).toEqual([]);
    expect((await call("POST", "/api/admin/groups/halloy/channels", { name: "dev" })).status).toBe(201);
    expect((await call("POST", "/api/admin/groups/halloy/channels", { name: "#support" })).status).toBe(201);
    expect(created).toEqual(["#halloy-dev workspace", "#halloy-support workspace"]);
    expect((await call("POST", "/api/admin/groups/halloy/channels", { name: "ninth" })).status).toBe(409);

    const response = await call("DELETE", "/api/admin/groups/halloy/channels/halloy-dev");
    expect((await response.json() as any).group.channels).toHaveLength(7);
    // The channel itself stays.
    expect(db.query("SELECT 1 FROM channels WHERE channel = '#halloy-dev'").get()).toBeTruthy();
    expect((await call("DELETE", "/api/admin/groups/halloy/channels/halloy-dev")).status).toBe(404);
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
    expect(groups.channelGroup("halloy")!.channels.map((item) => item.name)).toEqual(["general", "feedback", "issues", "discussions"]);
    expect((await call("DELETE", "/api/admin/groups/nope")).status).toBe(404);
  });
});

describe("public group page", () => {
  test("an active group has a page; only its #general can be read signed out", async () => {
    await halloy();
    db.query("INSERT INTO channels (channel, owner, visibility, created_at) VALUES ('#team', 'ada', 'workspace', 1)").run();
    expect((await app.request("/g/halloy")).status).toBe(200);
    expect((await app.request("/g/Halloy")).status).toBe(200);
    expect((await app.request("/g/nope")).status).toBe(404);

    const response = await app.request("/api/groups/halloy/public");
    expect(response.status).toBe(200);
    const { group } = await response.json() as any;
    expect(Object.keys(group).sort()).toEqual(["channels", "description", "iconUrl", "name", "preview", "readmeVersion", "repo", "slug", "website"]);
    expect(group).toMatchObject({ slug: "halloy", name: "Halloy", description: "An IRC client", repo: "squidowl/halloy", preview: "#halloy-general" });
    expect(group.channels.map((item: any) => item.name)).toEqual(["general", "feedback", "issues", "prs", "discussions"]);
    expect(group.channels[2]).toEqual({ channel: "#halloy-issues", name: "issues", heading: "Issues from squidowl/halloy, posted here as they change.", link: "https://github.com/squidowl/halloy/issues" });

    expect(peekable("#halloy-general")).toBe(true);
    for (const channel of ["#halloy-issues", "#halloy-feedback", "#team", "#lobby"]) expect(peekable(channel)).toBe(false);
    // 503 is the stubbed reader failing: the request got past the gate. The others never reach it.
    expect((await app.request("/api/peek/halloy-general")).status).toBe(503);
    expect((await app.request("/api/peek/halloy-issues")).status).toBe(404);
    expect((await app.request("/api/peek/team")).status).toBe(404);
  });

  test("suspended, private or archived: nothing is readable", async () => {
    await halloy();
    db.query("UPDATE channels SET archived_at = 1 WHERE channel = '#halloy-general'").run();
    expect(peekable("#halloy-general")).toBe(false);
    expect(((await (await app.request("/api/groups/halloy/public")).json()) as any).group.preview).toBeNull();
    db.query("UPDATE channels SET archived_at = NULL, visibility = 'secret' WHERE channel = '#halloy-general'").run();
    expect(peekable("#halloy-general")).toBe(false);
    db.query("UPDATE channels SET visibility = 'workspace' WHERE channel = '#halloy-general'").run();
    expect(peekable("#halloy-general")).toBe(true);

    await call("PATCH", "/api/admin/groups/halloy", { status: "suspended" });
    expect((await app.request("/g/halloy")).status).toBe(404);
    expect((await app.request("/api/groups/halloy/public")).status).toBe(404);
    expect((await app.request("/api/peek/halloy-general")).status).toBe(404);
    // Removing #general from the group ends its preview too.
    await call("PATCH", "/api/admin/groups/halloy", { status: "active" });
    await call("DELETE", "/api/admin/groups/halloy/channels/halloy-general");
    expect((await app.request("/api/peek/halloy-general")).status).toBe(404);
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
    const joined = ["#halloy-feedback", "#halloy-general", "#halloy-issues", "#halloy-prs"];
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

describe("website", () => {
  test("an admin sets and clears it; only https addresses are kept", async () => {
    await halloy();
    const response = await call("PATCH", "/api/admin/groups/halloy", { website: "https://halloy.squidowl.org" });
    expect(response.status).toBe(200);
    expect((await response.json() as any).group.website).toBe("https://halloy.squidowl.org");
    for (const bad of ["ftp://halloy.example", "https://a b.example", `https://${"x".repeat(200)}.example`, "javascript:alert(1)", 7]) {
      expect((await call("PATCH", "/api/admin/groups/halloy", { website: bad })).status).toBe(400);
    }
    expect(groups.channelGroup("halloy")!.website).toBe("https://halloy.squidowl.org");
    expect((await call("PATCH", "/api/admin/groups/halloy", { website: "" })).status).toBe(200);
    expect(groups.channelGroup("halloy")!.website).toBe("");
  });
});

describe("description", () => {
  test("it is the group's one text: an admin sets and clears it, and a second one is not kept", async () => {
    await halloy();
    let response = await call("PATCH", "/api/admin/groups/halloy", { description: "  A fast IRC client.  ", intro: "ignored now" });
    expect(response.status).toBe(200);
    const group = (await response.json() as any).group;
    expect(group.description).toBe("A fast IRC client.");
    expect(group.intro).toBeUndefined();
    for (const bad of ["x".repeat(201), "two\nlines", "tab\there", 7]) {
      expect((await call("PATCH", "/api/admin/groups/halloy", { description: bad })).status).toBe(400);
    }
    // Other fields leave it alone; "" clears it, and it stays cleared.
    await call("PATCH", "/api/admin/groups/halloy", { name: "Halloy IRC" });
    expect(groups.channelGroup("halloy")!.description).toBe("A fast IRC client.");
    expect((await call("PATCH", "/api/admin/groups/halloy", { description: "" })).status).toBe(200);
    expect(groups.channelGroup("halloy")!.description).toBe("");
    expect((db.query("SELECT readme_intro FROM channel_groups WHERE slug = 'halloy'").get() as any).readme_intro).toBe("");
  });
});
