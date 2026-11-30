import "./fixture.ts";

import { createHash, createHmac, randomBytes } from "node:crypto";
import { beforeEach, describe, expect, mock, test } from "bun:test";

// Connecting a GitHub repository. GitHub is a fake fetch and Ergo is stubbed, so this proves the
// state, the checks, the pending group, approval and the webhook, not the real App.
const created: string[] = [];
const posted: { channel: string; text: string }[] = [];
const grants = await import("../src/grants.ts");
mock.module("../src/grants.ts", () => ({
  ...grants,
  createChannel: async (channel: string, owner: string, visibility: string) => { created.push(`${channel} ${owner} ${visibility}`); },
  setChannelTopic: async () => {},
}));
const adminOps = await import("../src/admin-ops.ts");
mock.module("../src/admin-ops.ts", () => ({ ...adminOps, opAdmins: async () => {} }));
const notes = await import("../src/update-notes.ts");
mock.module("../src/update-notes.ts", () => ({ ...notes, postNote: async (channel: string, text: string) => { posted.push({ channel, text }); } }));

for (const name of ["GITHUB_APP_ID", "GITHUB_APP_SLUG", "GITHUB_APP_CLIENT_ID", "GITHUB_APP_CLIENT_SECRET", "GITHUB_APP_PRIVATE_KEY", "GITHUB_APP_WEBHOOK_SECRET"]) delete process.env[name];
process.env.IRC_CHANNEL = "#lobby";
const { db } = await import("../src/db.ts");
const { app } = await import("../src/server.ts");
// GitHub is never asked from this file: the routes get a fetch that is always offline.
(await import("../src/routes/channel-groups.ts")).setGroupGithubFetch((async () => { throw new Error("offline"); }) as never);
const { setGithubFetch } = await import("../src/routes/github.ts");
const { resetRateLimits } = await import("../src/request-security.ts");
const githubApp = await import("../src/github-app.ts");
const connect = await import("../src/github-connect.ts");
const groups = await import("../src/channel-groups.ts");

// Made here for this run: nothing in this file is a real credential.
const CLIENT_SECRET = randomBytes(20).toString("hex");
const WEBHOOK_SECRET = randomBytes(20).toString("hex");
const USER_TOKEN = `ghu_${randomBytes(18).toString("hex")}`;
function configure(on = true): void {
  if (on) Object.assign(process.env, { GITHUB_APP_SLUG: "slirc-test", GITHUB_APP_CLIENT_ID: "Iv1.testclient", GITHUB_APP_CLIENT_SECRET: CLIENT_SECRET, GITHUB_APP_WEBHOOK_SECRET: WEBHOOK_SECRET });
  else for (const name of ["GITHUB_APP_SLUG", "GITHUB_APP_CLIENT_ID", "GITHUB_APP_CLIENT_SECRET", "GITHUB_APP_WEBHOOK_SECRET"]) delete process.env[name];
}

const ORIGIN = "https://app.example.test";
const sha = (value: string) => createHash("sha256").update(value).digest("hex");
db.query("INSERT OR IGNORE INTO accounts (nick, email, role, kind, verified_at, created_at) VALUES ('ada', 'ada@example.com', 'member', 'human', 1, 1)").run();
db.query("INSERT OR IGNORE INTO accounts (nick, email, role, kind, verified_at, created_at) VALUES ('eve', 'eve@example.com', 'member', 'human', 1, 1)").run();
for (const [token, nick] of [["admin-session", "bitbonsai"], ["ada-session", "ada"], ["ada-other-session", "ada"], ["eve-session", "eve"]]) {
  db.query("INSERT OR IGNORE INTO sessions (token_hash, nick, created_at) VALUES (?, ?, ?)").run(sha(token!), nick!, Date.now());
}
const cookie = (token: string) => ({ Cookie: `slirc_session=${token}` });
const write = (token: string, header: string) => ({ ...cookie(token), Origin: ORIGIN, "Content-Type": "application/json", [header]: "1" });
const adminCall = (method: string, path: string, body: unknown = {}) => app.request(path, { method, headers: write("admin-session", "X-Slirc-Admin"), body: JSON.stringify(body) });

// GitHub's side of the conversation. Each test changes only what it is about.
type Fake = { user: Record<string, unknown>; installations: number[]; repos: Record<string, unknown>[]; readme: string | null; reposStatus: number; tokenStatus: number; tokenForm: boolean; redirect: string };
const DAY = 24 * 60 * 60_000;
const repo = (patch: Record<string, unknown> = {}) => ({
  full_name: "squidowl/halloy", description: "An IRC client <b>in</b> Rust", private: false, visibility: "public", fork: false,
  license: { spdx_id: "GPL-3.0" }, permissions: { admin: true, push: true, pull: true }, owner: { login: "squidowl", avatar_url: "https://avatars.githubusercontent.com/u/1234?v=4" }, ...patch,
});
let fake: Fake;
const calls: { url: string; auth: string; body: string }[] = [];
const fakeFetch = async (url: string, init: RequestInit) => {
  const headers = init.headers as Record<string, string>;
  calls.push({ url, auth: headers.Authorization || "", body: String(init.body ?? "") });
  expect(init.redirect).toBe("manual");
  if (fake.redirect) return new Response(null, { status: 302, headers: { Location: fake.redirect } });
  if (url === "https://github.com/login/oauth/access_token") {
    if (fake.tokenStatus !== 200) return Response.json({ error: "bad_verification_code" });
    return fake.tokenForm ? new Response(`access_token=${USER_TOKEN}&token_type=bearer`) : Response.json({ access_token: USER_TOKEN, token_type: "bearer" });
  }
  if (headers.Authorization !== `Bearer ${USER_TOKEN}`) return Response.json({ message: "Bad credentials" }, { status: 401 });
  if (url === "https://api.github.com/user") return Response.json(fake.user);
  if (url === "https://api.github.com/user/installations?per_page=100") return Response.json({ total_count: fake.installations.length, installations: fake.installations.map((id) => ({ id })) });
  if (url.startsWith("https://api.github.com/user/installations/77/repositories")) return fake.reposStatus === 200 ? Response.json({ total_count: fake.repos.length, repositories: fake.repos }) : Response.json({ message: "Not Found" }, { status: 404 });
  if (/^https:\/\/api\.github\.com\/repos\/[^/]+\/[^/]+\/readme$/.test(url)) return fake.readme === null ? Response.json({ message: "Not Found" }, { status: 404 }) : new Response(fake.readme);
  return Response.json({ message: "Not Found" }, { status: 404 });
};

async function start(token = "ada-session"): Promise<string> {
  const response = await app.request("/api/github/connect", { method: "POST", headers: write(token, "X-Slirc-Groups"), body: "{}" });
  expect(response.status).toBe(200);
  const { url } = await response.json() as { url: string };
  const query = new URL(url).searchParams;
  expect(url.startsWith("https://github.com/login/oauth/authorize?")).toBe(true);
  expect([query.get("client_id"), query.get("code_challenge_method"), query.get("redirect_uri")]).toEqual(["Iv1.testclient", "S256", "https://app.example.test/api/github/callback"]);
  challenge = query.get("code_challenge")!;
  return query.get("state")!;
}
let challenge = "";
const callback = (state: string, token = "ada-session", query = "code=abc123") =>
  app.request(`/api/github/callback?${query}&state=${encodeURIComponent(state)}`, { headers: cookie(token) });
const result = async (token = "ada-session") => ((await (await app.request("/api/github/connect-result", { headers: cookie(token) })).json()) as any).result as { ok: boolean; message: string } | null;
async function attempt(token = "ada-session") {
  const response = await callback(await start(token), token);
  expect(response.status).toBe(302);
  return { ...(await result(token))!, location: response.headers.get("Location") };
}
const INSTALL = "https://github.com/apps/slirc-test/installations/new";
// The maintainer's own calls, as the Channels page makes them.
const manage = (token: string, method: string, path: string, body?: unknown) =>
  app.request(path, { method, headers: method === "GET" ? cookie(token) : write(token, "X-Slirc-Groups"), body: body === undefined ? undefined : JSON.stringify(body) });

beforeEach(() => {
  configure();
  setGithubFetch(fakeFetch as never);
  resetRateLimits();
  created.length = 0; posted.length = 0; calls.length = 0;
  fake = { user: { id: 4242, login: "casperstorm", created_at: new Date(Date.now() - 400 * DAY).toISOString() }, installations: [77], tokenForm: false, repos: [repo()], readme: "# Halloy\n\n[![CI](badge.svg)](ci)\n\nHalloy is an **IRC** client <script>alert(1)</script> written in [Rust](https://rust-lang.org).", reposStatus: 200, tokenStatus: 200, redirect: "" };
  db.exec("DELETE FROM channel_group_members; DELETE FROM channel_groups; DELETE FROM channels; DELETE FROM channel_members; DELETE FROM group_blocklist; DELETE FROM github_connect_states; DELETE FROM meta WHERE key LIKE 'github-connect:%'");
});

describe("off without the App", () => {
  test("no env, no feature: every route is not found and nothing is offered", async () => {
    configure(false);
    expect(githubApp.githubAppEnabled()).toBe(false);
    expect(githubApp.installUrl()).toBeNull();
    expect(githubApp.authorizeUrl("x", "y")).toBeNull();
    expect((await app.request("/api/github/connect", { method: "POST", headers: write("ada-session", "X-Slirc-Groups"), body: "{}" })).status).toBe(404);
    expect((await app.request("/api/github/callback?code=a&installation_id=1&state=b", { headers: cookie("ada-session") })).status).toBe(404);
    expect((await app.request("/api/github/connect-result", { headers: cookie("ada-session") })).status).toBe(404);
    expect((await app.request("/api/github/app-webhook", { method: "POST", body: "{}" })).status).toBe(404);
    expect(((await (await app.request("/auth/me", { headers: cookie("ada-session") })).json()) as any).githubConnect).toBe(false);
    expect(calls).toEqual([]);
    // Half a configuration is still off.
    process.env.GITHUB_APP_SLUG = "slirc-test";
    expect(githubApp.githubAppEnabled()).toBe(false);
  });

  test("with the App set up the page is told, and secrets stay on the server", async () => {
    const me = await (await app.request("/auth/me", { headers: cookie("ada-session") })).text();
    expect(JSON.parse(me).githubConnect).toBe(true);
    expect(me).not.toContain(CLIENT_SECRET);
    expect(me).not.toContain(WEBHOOK_SECRET);
  });
});

describe("state", () => {
  test("starting needs a verified member and a same-origin request", async () => {
    expect((await app.request("/api/github/connect", { method: "POST", body: "{}" })).status).toBe(401);
    expect((await app.request("/api/github/connect", { method: "POST", headers: { ...cookie("ada-session"), "Content-Type": "application/json" }, body: "{}" })).status).toBe(403);
    expect(db.query("SELECT COUNT(*) AS n FROM github_connect_states").get()).toEqual({ n: 0 });
  });

  test("a state works once, only for the session that started it, and only for a while", async () => {
    const state = await start();
    // Only its hash is stored.
    expect(JSON.stringify(db.query("SELECT * FROM github_connect_states").all())).not.toContain(state);
    expect((await attempt()).ok).toBe(true);

    // Replay of a spent state and a made-up one: GitHub is not even asked.
    for (const bad of [state, "A".repeat(43)]) {
      const calledBefore = calls.length;
      await callback(bad);
      expect((await result())!.message).toContain("expired or was already used");
      expect(calls.length).toBe(calledBefore);
    }
    // Back from installing the app, GitHub may send a code and no state: nothing is done with it.
    const before = calls.length;
    const response = await app.request("/api/github/callback?code=abc123&installation_id=77&setup_action=install", { headers: cookie("ada-session") });
    expect(response.headers.get("Location")).toBe("/channels");
    expect((await result())!.message).toContain("press Connect a GitHub repo once more");
    expect(calls.length).toBe(before);

    // Someone else's session, and the same member's other session, cannot finish it. The try spends it.
    for (const other of ["eve-session", "ada-other-session"]) {
      const mine = await start();
      await callback(mine, other);
      expect((await result(other))!.message).toContain("expired or was already used");
      await callback(mine);
      expect((await result())!.ok).toBe(false);
    }

    expect(connect.takeConnectState(connect.newConnectState("acct", "sess", 1_000).state, "acct", "sess", 1_000 + connect.STATE_TTL_MS + 1)).toBeNull();
    const fresh = connect.newConnectState("acct", "sess", 1_000);
    const verifier = connect.takeConnectState(fresh.state, "acct", "sess", 2_000)!;
    expect(createHash("sha256").update(verifier).digest("base64url")).toBe(fresh.challenge);
    expect(db.query("SELECT COUNT(*) AS n FROM channel_groups").get()).toEqual({ n: 1 });
  });

  test("signed out, the callback does nothing", async () => {
    const state = await start();
    const response = await app.request(`/api/github/callback?code=abc&installation_id=77&state=${state}`);
    expect(response.status).toBe(302);
    expect(response.headers.get("Location")).toBe("/");
    expect(calls).toEqual([]);
  });
});

describe("checks", () => {
  const refused: [string, (f: Fake) => void, string][] = [
    ["not an admin of the repository", (f) => { f.repos = [repo({ permissions: { admin: false, push: true, pull: true } })]; }, "You need admin permission on squidowl/halloy"],
    ["no permissions listed", (f) => { f.repos = [repo({ permissions: undefined })]; }, "You need admin permission"],
    ["a private repository", (f) => { f.repos = [repo({ private: true, visibility: "private" })]; }, "Only public repositories"],
    ["an internal repository", (f) => { f.repos = [repo({ visibility: "internal" })]; }, "Only public repositories"],
    ["a fork", (f) => { f.repos = [repo({ fork: true })]; }, "Forks can't be connected"],
    ["no README", (f) => { f.readme = null; }, "needs a README"],
    ["no license", (f) => { f.repos = [repo({ license: null })]; }, "needs a license"],
    ["a new GitHub account", (f) => { f.user.created_at = new Date(Date.now() - 30 * DAY).toISOString(); }, "at least 90 days old"],
    ["several repositories, none of them allowed", (f) => { f.repos = [repo({ fork: true }), repo({ full_name: "squidowl/other", permissions: { admin: false } })]; }, "None of the repositories the app is on"],
    ["an installation GitHub will not list", (f) => { f.reposStatus = 404; }, "did not list the repositories"],
    ["a refused code", (f) => { f.tokenStatus = 400; }, "did not accept the sign-in"],
    ["a user GitHub will not name", (f) => { f.user = { id: "nope" }; }, "did not say who you are"],
    ["a redirect to another host", (f) => { f.redirect = "https://evil.example/steal"; }, "unexpected redirect"],
  ];
  for (const [name, change, message] of refused) {
    test(`refused: ${name}`, async () => {
      change(fake);
      const outcome = await attempt();
      expect(outcome.ok).toBe(false);
      expect(outcome.message).toContain(message);
      expect(db.query("SELECT COUNT(*) AS n FROM channel_groups").get()).toEqual({ n: 0 });
      expect(created).toEqual([]);
    });
  }

  test("with the app on no repository yet, the member is sent to install it", async () => {
    for (const change of [(f: Fake) => { f.installations = []; }, (f: Fake) => { f.repos = []; }, (f: Fake) => { f.repos = [repo({ full_name: "../../etc/passwd" })]; }]) {
      change(fake);
      const outcome = await attempt();
      expect(outcome.location).toBe(INSTALL);
      expect(outcome.message).toContain("Install the Slirc app on the repository you want to connect");
    }
    expect(db.query("SELECT COUNT(*) AS n FROM channel_groups").get()).toEqual({ n: 0 });
  });

  test("among several installed repositories, the only one this person could connect is taken", async () => {
    fake.installations = [77, 77];
    fake.repos = [repo({ full_name: "squidowl/private-notes", private: true, visibility: "private" }), repo({ full_name: "someone/elses", permissions: { admin: false } }), repo()];
    expect((await attempt()).ok).toBe(true);
    expect(groups.channelGroups().map((group) => group.repo)).toEqual(["squidowl/halloy"]);
  });

  test("a member who says no on GitHub, and a token answered as a form", async () => {
    await callback(await start(), "ada-session", "error=access_denied");
    expect((await result())!.message).toContain("did not confirm your account");
    expect(calls).toEqual([]);
    fake.tokenForm = true;
    expect((await attempt()).ok).toBe(true);
  });

  test("two groups per GitHub account, and a repository connects once", async () => {
    expect((await attempt()).ok).toBe(true);
    expect((await attempt()).location).toBe(INSTALL);
    fake.repos = [repo({ full_name: "squidowl/second" })];
    expect((await attempt("eve-session")).ok).toBe(true);
    fake.repos = [repo({ full_name: "squidowl/third" })];
    expect((await attempt()).message).toContain("up to 2 repositories");
  });
});

describe("the pending group", () => {
  test("a good repository becomes a pending group with no channels, and the token is kept nowhere", async () => {
    const outcome = await attempt();
    expect(outcome).toEqual({ ok: true, message: "squidowl/halloy is connected. An admin will review it, and its channels appear once it is approved.", slug: "halloy", badge: false, location: "/channels" });
    expect(await result()).toBeNull();
    const row = db.query("SELECT slug, name, description, repo_full_name, icon_url, readme_intro, github_owner_id, github_login, status FROM channel_groups").get();
    expect(row).toEqual({
      slug: "halloy", name: "halloy", description: "An IRC client <b>in</b> Rust", repo_full_name: "squidowl/halloy", icon_url: "",
      readme_intro: "", github_owner_id: "4242", github_login: "casperstorm", status: "pending",
    });
    expect(created).toEqual([]);
    expect(db.query("SELECT COUNT(*) AS n FROM channels").get()).toEqual({ n: 0 });

    // The code went to GitHub once with the client secret; the token only ever rode in a header.
    expect(calls.map((call) => call.url.replace(/\?.*/, ""))).toEqual([
      "https://github.com/login/oauth/access_token", "https://api.github.com/user", "https://api.github.com/user/installations", "https://api.github.com/user/installations/77/repositories", "https://api.github.com/repos/squidowl/halloy/readme",
    ]);
    const sent = JSON.parse(calls[0]!.body);
    expect({ ...sent, code_verifier: "" }).toEqual({ client_id: "Iv1.testclient", client_secret: CLIENT_SECRET, code: "abc123", code_verifier: "", redirect_uri: "https://app.example.test/api/github/callback" });
    // The verifier GitHub gets is the one whose hash went out with the state.
    expect(createHash("sha256").update(sent.code_verifier).digest("base64url")).toBe(challenge);
    const stored = JSON.stringify([db.query("SELECT * FROM channel_groups").all(), db.query("SELECT * FROM meta").all(), db.query("SELECT * FROM github_connect_states").all()]);
    for (const secret of [USER_TOKEN, CLIENT_SECRET, "abc123", sent.code_verifier]) expect(stored).not.toContain(secret);

    // Waiting for review it is nowhere: not in the list members get, not joinable, no public page.
    expect(((await (await app.request("/auth/me", { headers: cookie("ada-session") })).json()) as any).channelGroups).toEqual([]);
    expect((await app.request("/api/groups/halloy/join", { method: "POST", headers: write("ada-session", "X-Slirc-Groups"), body: "{}" })).status).toBe(404);
    expect((await app.request("/g/halloy")).status).toBe(404);
    expect((await app.request("/api/groups/halloy/public")).status).toBe(404);
  });

  test("a taken name gets a digit, and an existing channel is never taken over", async () => {
    db.query("INSERT INTO channels (channel, owner, visibility, created_at) VALUES ('#halloy-issues', 'eve', 'workspace', 1)").run();
    expect((await attempt()).ok).toBe(true);
    expect(groups.channelGroups().map((group) => group.slug)).toEqual(["halloy2"]);
    expect(await connect.freeGroupSlug("My.Cool_Project-With-A-Long-Name")).toBe("my-cool-project");
    expect(await connect.freeGroupSlug("dm")).toBe("dm2");
    expect(await connect.freeGroupSlug("...")).toBeNull();
  });

  test("an admin sees who connected it, approves it, and the channels are made for that member", async () => {
    await attempt();
    expect((await app.request("/api/admin/groups/halloy/approve", { method: "POST", headers: write("ada-session", "X-Slirc-Admin"), body: "{}" })).status).toBe(403);
    const listed = ((await (await adminCall("GET", "/api/admin/groups", undefined)).json()) as any).groups[0];
    expect(listed).toMatchObject({ slug: "halloy", status: "pending", repo: "squidowl/halloy", githubId: "4242", githubLogin: "casperstorm", requestedBy: "ada", channels: [] });
    expect((await adminCall("PATCH", "/api/admin/groups/halloy", { status: "active" })).status).toBe(409);

    const response = await adminCall("POST", "/api/admin/groups/halloy/approve");
    expect(response.status).toBe(200);
    const group = ((await response.json()) as any).group;
    expect(group.status).toBe("active");
    expect(created).toEqual(["#halloy-general ada workspace", "#halloy-feedback ada workspace", "#halloy-issues ada workspace", "#halloy-prs ada workspace", "#halloy-discussions ada workspace"]);
    expect(group.channels.find((channel: any) => channel.name === "issues")).toMatchObject({ heading: "Issues from squidowl/halloy, posted here as they change.", link: "https://github.com/squidowl/halloy/issues" });
    expect((await adminCall("POST", "/api/admin/groups/halloy/approve")).status).toBe(409);
    expect((await adminCall("POST", "/api/admin/groups/nope/approve")).status).toBe(404);
    // Members never get the GitHub identity; the public page gets the README's opening.
    const mine = ((await (await app.request("/auth/me", { headers: cookie("eve-session") })).json()) as any).channelGroups[0];
    expect(mine.slug).toBe("halloy");
    expect(JSON.stringify(mine)).not.toContain("casperstorm");
    expect(((await (await app.request("/api/groups/halloy/public")).json()) as any).group.description).toBe("An IRC client <b>in</b> Rust");
  });

  test("with several repositories, the page offers the ones allowed, and a pick becomes the project", async () => {
    fake.repos = [repo(), repo({ full_name: "squidowl/other" }), repo({ full_name: "squidowl/fork", fork: true })];
    const outcome = await attempt() as any;
    expect(outcome).toMatchObject({ ok: false, message: "Pick the repository for your project.", pick: ["squidowl/halloy", "squidowl/other"] });
    expect(groups.channelGroups()).toEqual([]);
    const pick = (repoName: string, token = "ada-session") => app.request("/api/github/connect/pick", { method: "POST", headers: write(token, "X-Slirc-Groups"), body: JSON.stringify({ repo: repoName }) });
    // Only a listed repository, and only for the account it was listed for.
    expect(((await (await pick("squidowl/fork")).json()) as any).result).toEqual({ ok: false, message: "Pick one of the repositories listed." });
    expect(((await (await pick("squidowl/other", "eve-session")).json()) as any).result.ok).toBe(false);
    const chosen = ((await (await pick("SQUIDOWL/other")).json()) as any).result;
    expect(chosen).toMatchObject({ ok: true, slug: "other" });
    expect(groups.channelGroup("other")).toMatchObject({ repo: "squidowl/other", status: "pending" });
    // The list ends once it made a project.
    expect(((await (await pick("squidowl/halloy")).json()) as any).result.message).toContain("expired");
  });

  test("a live project's badge counts its people for shields.io; a pending, suspended or private one has none", async () => {
    await attempt();
    expect((await app.request("/api/groups/halloy/badge")).status).toBe(404);
    await adminCall("POST", "/api/admin/groups/halloy/approve");
    const response = await app.request("/api/groups/halloy/badge");
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("public, max-age=300");
    expect(await response.json()).toEqual({ schemaVersion: 1, label: "chat on Slirc", message: "1 member", color: "62f6a7", cacheSeconds: 300 });
    await app.request("/api/groups/halloy/join", { method: "POST", headers: write("eve-session", "X-Slirc-Groups"), body: "{}" });
    expect(((await (await app.request("/api/groups/halloy/badge")).json()) as any).message).toBe("2 members");
    expect(((await (await manage("ada-session", "GET", "/api/groups/halloy/manage")).json()) as any).group.badge).toBe(true);
    process.env.SLIRC_MODE = "private_workspace";
    try { expect((await app.request("/api/groups/halloy/badge")).status).toBe(404); } finally { process.env.SLIRC_MODE = "public_playground"; }
    await adminCall("PATCH", "/api/admin/groups/halloy", { status: "suspended" });
    expect((await app.request("/api/groups/halloy/badge")).status).toBe(404);
  });

  test("live projects are listed for anyone, and the projects page escapes what they say", async () => {
    await attempt();
    expect(((await (await app.request("/api/groups")).json()) as any).projects).toEqual([]);
    await adminCall("POST", "/api/admin/groups/halloy/approve");
    groups.updateGroup("halloy", { name: "Halloy <script>", description: "IRC & more" });
    const listed = ((await (await app.request("/api/groups")).json()) as any).projects;
    expect(listed).toEqual([{ slug: "halloy", name: "Halloy <script>", description: "IRC & more", repo: "squidowl/halloy", website: "", iconUrl: "", memberCount: 1, url: "/g/halloy" }]);
    const page = await app.request("/projects");
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain('<a href="/g/halloy">');
    expect(html).toContain("Halloy &lt;script&gt;");
    expect(html).toContain("IRC &amp; more · squidowl/halloy · 1 member");
    expect(html).not.toContain("<script>");
    expect(html).toContain('<a href="/new">Add your project</a>');
    process.env.SLIRC_MODE = "private_workspace";
    try {
      expect((await app.request("/api/groups")).status).toBe(404);
      expect((await app.request("/projects")).status).toBe(404);
    } finally { process.env.SLIRC_MODE = "public_playground"; }
  });

  test("connecting from the Mac or iOS app hands the code back to the app, and its web view finishes", async () => {
    const response = await app.request("/api/github/connect", { method: "POST", headers: write("ada-session", "X-Slirc-Groups"), body: JSON.stringify({ native: true }) });
    const state = new URL(((await response.json()) as any).url).searchParams.get("state")!;
    // The sheet, signed in to nothing here.
    const sheet = await app.request(`/api/github/callback?code=abc123&state=${state}`);
    expect(sheet.headers.get("Location")).toBe(`slirc-auth://github?code=abc123&state=${state}`);
    expect(groups.channelGroups()).toEqual([]);
    // The starter's web view finishes it, once.
    expect((await callback(state, "ada-session", "code=abc123&in_app=1")).headers.get("Location")).toBe("/channels");
    expect(groups.channelGroup("halloy")).toMatchObject({ repo: "squidowl/halloy", status: "pending" });
    await callback(state, "ada-session", "code=abc123&in_app=1");
    expect(((await result()) as any).message).toContain("expired or was already used");
  });

  test("with approval off, a connected repository goes live at once with its five channels", async () => {
    process.env.SLIRC_GROUP_APPROVAL = "auto";
    try {
      const outcome = await attempt();
      expect(outcome).toMatchObject({ ok: true, message: "squidowl/halloy is live. Its channels are in your sidebar." });
      expect(groups.channelGroup("halloy")!.status).toBe("active");
      expect(created).toEqual(["#halloy-general ada workspace", "#halloy-feedback ada workspace", "#halloy-issues ada workspace", "#halloy-prs ada workspace", "#halloy-discussions ada workspace"]);
      expect(((await (await app.request("/auth/me", { headers: cookie("ada-session") })).json()) as any).channelGroups[0]).toMatchObject({ slug: "halloy", canManage: true });
      // Admins can still suspend it.
      expect((await adminCall("PATCH", "/api/admin/groups/halloy", { status: "suspended" })).status).toBe(200);
    } finally { delete process.env.SLIRC_GROUP_APPROVAL; }
  });

  test("approval refuses a channel made in the meantime", async () => {
    await attempt();
    db.query("INSERT INTO channels (channel, owner, visibility, created_at) VALUES ('#halloy-prs', 'eve', 'workspace', 1)").run();
    const response = await adminCall("POST", "/api/admin/groups/halloy/approve");
    expect(response.status).toBe(409);
    expect(((await response.json()) as any).error).toContain("#halloy-prs already exists");
    expect(groups.channelGroup("halloy")!.status).toBe("pending");
  });

  test("an admin picks which channels approval makes", async () => {
    await attempt();
    for (const channels of [[], ["general", "bad name"], ["#"], "general", Array.from({ length: 9 }, (_, n) => `c${n}`)]) {
      expect((await adminCall("POST", "/api/admin/groups/halloy/approve", { channels })).status).toBe(400);
    }
    expect(created).toEqual([]);
    expect(groups.channelGroup("halloy")!.status).toBe("pending");
    const response = await adminCall("POST", "/api/admin/groups/halloy/approve", { channels: ["general", "#Issues", "issues", "dev"] });
    expect(response.status).toBe(200);
    expect(created).toEqual(["#halloy-general ada workspace", "#halloy-issues ada workspace", "#halloy-dev ada workspace"]);
    expect(groups.channelGroup("halloy")!.channels.map((channel) => channel.name)).toEqual(["general", "issues", "dev"]);
    expect(groups.channelGroup("halloy")!.status).toBe("active");
  });

  test("reject removes it; with block, the repository and the GitHub account cannot come back", async () => {
    await attempt();
    expect((await adminCall("DELETE", "/api/admin/groups/halloy", { block: true })).status).toBe(204);
    expect(groups.channelGroup("halloy")).toBeNull();
    expect(db.query("SELECT kind, value FROM group_blocklist ORDER BY kind").all()).toEqual([{ kind: "github_user", value: "4242" }, { kind: "repo", value: "squidowl/halloy" }]);
    expect((await attempt()).message).toBe("This repository can't be connected here.");
    // Same account, another repository; another account, the same repository.
    fake.repos = [repo({ full_name: "squidowl/other" })];
    expect((await attempt()).message).toBe("This repository can't be connected here.");
    fake.repos = [repo({ full_name: "SquidOwl/Halloy" })]; fake.user = { ...fake.user, id: 99, login: "someone" };
    expect((await attempt()).message).toBe("This repository can't be connected here.");

    // Without block, a rejected repository may ask again.
    db.exec("DELETE FROM group_blocklist");
    await attempt();
    expect((await adminCall("DELETE", "/api/admin/groups/halloy", {})).status).toBe(204);
    expect((await attempt()).ok).toBe(true);
    // Suspending an approved group can block too.
    await adminCall("POST", "/api/admin/groups/halloy/approve");
    expect((await adminCall("PATCH", "/api/admin/groups/halloy", { status: "suspended", block: true })).status).toBe(200);
    expect(db.query("SELECT COUNT(*) AS n FROM group_blocklist").get()).toEqual({ n: 2 });
  });
});

describe("webhook", () => {
  const sign = (body: string, secret = WEBHOOK_SECRET) => `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;
  const deliver = (event: string, payload: unknown, options: { signature?: string; id?: string } = {}) => {
    const body = JSON.stringify(payload);
    return app.request("/api/github/app-webhook", { method: "POST", headers: { "Content-Type": "application/json", "X-GitHub-Event": event, "X-GitHub-Delivery": options.id ?? randomBytes(8).toString("hex"), "X-Hub-Signature-256": options.signature ?? sign(body) }, body });
  };
  const repository = { full_name: "squidowl/halloy" };
  const issue = { action: "opened", repository, issue: { number: 12, title: "Crash on start", html_url: "https://github.com/squidowl/halloy/issues/12", user: { login: "octocat" } } };

  test("only a correctly signed delivery is read", async () => {
    await attempt(); await adminCall("POST", "/api/admin/groups/halloy/approve");
    expect((await deliver("issues", issue, { signature: sign(JSON.stringify(issue), "wrong-secret") })).status).toBe(401);
    expect((await deliver("issues", issue, { signature: "" })).status).toBe(401);
    expect((await deliver("issues", issue, { signature: "sha256=zz" })).status).toBe(401);
    expect(posted).toEqual([]);
    const response = await deliver("issues", issue, { id: "delivery-1" });
    expect(response.status).toBe(202);
    expect(posted).toEqual([{ channel: "#halloy-issues", text: "Issue #12 opened by octocat in squidowl/halloy: Crash on start\nhttps://github.com/squidowl/halloy/issues/12" }]);
    // GitHub retries a delivery under the same id; it posts once.
    expect((await deliver("issues", issue, { id: "delivery-1" })).status).toBe(200);
    expect(posted).toHaveLength(1);
  });

  test("each event goes to its channel", async () => {
    await attempt(); await adminCall("POST", "/api/admin/groups/halloy/approve");
    await deliver("pull_request", { action: "closed", repository, pull_request: { number: 7, title: "Fix crash", merged: true, user: { login: "ada" } } });
    await deliver("discussion", { action: "created", repository, discussion: { number: 3, title: "Roadmap?", html_url: "https://github.com/squidowl/halloy/discussions/3", user: { login: "bob" } } });
    await deliver("release", { action: "published", repository, release: { tag_name: "v1.2.0", name: "Spring release", html_url: "https://github.com/squidowl/halloy/releases/tag/v1.2.0", author: { login: "casperstorm" } } });
    expect(posted).toEqual([
      { channel: "#halloy-prs", text: "Pull request #7 merged by ada in squidowl/halloy: Fix crash\nhttps://github.com/squidowl/halloy/pull/7" },
      { channel: "#halloy-discussions", text: "Discussion #3 opened by bob in squidowl/halloy: Roadmap?\nhttps://github.com/squidowl/halloy/discussions/3" },
      { channel: "#halloy-general", text: "Release v1.2.0 published by casperstorm in squidowl/halloy: Spring release\nhttps://github.com/squidowl/halloy/releases/tag/v1.2.0" },
    ]);
    posted.length = 0;
    // Nothing to say: another action, a draft release, an event Slirc does not post, a line break in a title.
    for (const [event, payload] of [
      ["issues", { ...issue, action: "labeled" }], ["release", { action: "published", repository, release: { tag_name: "v2", draft: true } }], ["star", { action: "created", repository }],
      ["installation", { action: "deleted" }], ["release", { action: "created", repository, release: { tag_name: "v2" } }],
    ] as const) expect((await deliver(event, payload)).status).toBe(202);
    expect(posted).toEqual([]);
    await deliver("issues", { ...issue, issue: { ...issue.issue, number: 13, title: "one\r\nPRIVMSG #lobby :two" } });
    expect(posted[0]!.text.split("\n")).toHaveLength(2);
  });

  test("a repository without an active group is ignored", async () => {
    expect((await deliver("issues", issue)).status).toBe(202);
    await attempt();
    expect((await deliver("issues", issue)).status).toBe(202);
    await adminCall("POST", "/api/admin/groups/halloy/approve");
    await adminCall("PATCH", "/api/admin/groups/halloy", { status: "suspended" });
    expect((await deliver("issues", issue)).status).toBe(202);
    expect((await deliver("issues", { ...issue, repository: { full_name: "someone/else" } })).status).toBe(202);
    expect(posted).toEqual([]);
    // A group that dropped the channel gets nothing for that event.
    await adminCall("PATCH", "/api/admin/groups/halloy", { status: "active" });
    await adminCall("DELETE", "/api/admin/groups/halloy/channels/halloy-issues");
    expect((await deliver("issues", issue)).status).toBe(202);
    expect(posted).toEqual([]);
  });

  // The member who connected the group runs its five channels; nobody else but an admin may.

  test("the maintainer switches a channel off and on, and its events are dropped while it's off", async () => {
    await attempt(); await adminCall("POST", "/api/admin/groups/halloy/approve");
    const me = ((await (await app.request("/auth/me", { headers: cookie("ada-session") })).json()) as any).channelGroups[0];
    expect(me.canManage).toBe(true);
    expect(((await (await app.request("/auth/me", { headers: cookie("eve-session") })).json()) as any).channelGroups[0].canManage).toBe(false);
    expect((await manage("eve-session", "GET", "/api/groups/halloy/manage")).status).toBe(404);
    expect((await manage("eve-session", "PUT", "/api/groups/halloy/channels/issues", { on: false })).status).toBe(404);

    const view = ((await (await manage("ada-session", "GET", "/api/groups/halloy/manage")).json()) as any).group;
    expect(view.channels.map((row: any) => [row.name, row.on])).toEqual([["general", true], ["feedback", true], ["issues", true], ["prs", true], ["discussions", true]]);

    const off = await manage("ada-session", "PUT", "/api/groups/halloy/channels/issues", { on: false });
    expect(off.status).toBe(200);
    expect(((await off.json()) as any).group.channels.find((row: any) => row.name === "issues")).toMatchObject({ on: false, defaultHeading: "Issues from squidowl/halloy, posted here as they change." });
    // The channel itself stays, as a plain public channel.
    expect(db.query("SELECT channel FROM channels WHERE channel = '#halloy-issues'").get()).toEqual({ channel: "#halloy-issues" });
    expect((await deliver("issues", issue)).status).toBe(202);
    expect(posted).toEqual([]);

    created.length = 0;
    expect((await manage("ada-session", "PUT", "/api/groups/halloy/channels/issues", { on: true })).status).toBe(200);
    expect(created).toEqual([]); // taken back, not made again
    await deliver("issues", issue);
    expect(posted.map((item) => item.channel)).toEqual(["#halloy-issues"]);

    // Only the five names, and on must be a boolean.
    expect((await manage("ada-session", "PUT", "/api/groups/halloy/channels/dev", { on: true })).status).toBe(404);
    expect((await manage("ada-session", "PUT", "/api/groups/halloy/channels/prs", { on: "yes" })).status).toBe(400);
    // A write without the header is refused.
    expect((await app.request("/api/groups/halloy/channels/prs", { method: "PUT", headers: { ...cookie("ada-session"), "Content-Type": "application/json" }, body: JSON.stringify({ on: false }) })).status).toBe(403);
  });

  test("the maintainer never takes over a channel someone else made under the group's name", async () => {
    await attempt(); await adminCall("POST", "/api/admin/groups/halloy/approve");
    await manage("ada-session", "PUT", "/api/groups/halloy/channels/prs", { on: false });
    db.query("UPDATE channels SET owner = 'eve' WHERE channel = '#halloy-prs'").run();
    const response = await manage("ada-session", "PUT", "/api/groups/halloy/channels/prs", { on: true });
    expect(response.status).toBe(409);
    expect(((await response.json()) as any).error).toContain("belongs to someone else");
    // An admin may.
    expect((await app.request("/api/groups/halloy/channels/prs", { method: "PUT", headers: write("admin-session", "X-Slirc-Groups"), body: JSON.stringify({ on: true }) })).status).toBe(200);
  });

  test("the maintainer writes a heading, and empty fields go back to the default", async () => {
    await attempt(); await adminCall("POST", "/api/admin/groups/halloy/approve");
    const saved = await manage("ada-session", "PATCH", "/api/groups/halloy/channels/general", { heading: "Say hi.", link: "halloy.example" });
    expect(((await saved.json()) as any).group.channels[0]).toMatchObject({ heading: "Say hi.", link: "https://halloy.example", written: true });
    expect((await manage("ada-session", "PATCH", "/api/groups/halloy/channels/general", { heading: "two\nlines" })).status).toBe(400);
    expect((await manage("ada-session", "PATCH", "/api/groups/halloy/channels/general", { link: "javascript:alert(1)" })).status).toBe(400);
    const back = await manage("ada-session", "PATCH", "/api/groups/halloy/channels/general", { heading: "", link: "" });
    expect(((await back.json()) as any).group.channels[0]).toMatchObject({ heading: "General chat about squidowl/halloy.", written: false });
    await manage("ada-session", "PUT", "/api/groups/halloy/channels/feedback", { on: false });
    expect((await manage("ada-session", "PATCH", "/api/groups/halloy/channels/feedback", { heading: "x" })).status).toBe(404);
  });
});

describe("the GitHub module", () => {
  test("only GitHub's own hosts are called, and a README becomes plain words", async () => {
    await expect(githubApp.readmeIntro(USER_TOKEN, "not a repo", fakeFetch as never)).rejects.toThrow("not a repository");
    await expect(githubApp.installationRepos(USER_TOKEN, "77/../../x", fakeFetch as never)).rejects.toThrow("no installation");
    expect(calls).toEqual([]);
    expect(githubApp.plainIntro("<h1 align=\"center\">Tool</h1>\n\n> A *fast* `thing`.\n\n```sh\nrm -rf /\n```\n- item <img src=x onerror=alert(1)>")).toBe("Tool A fast thing. item");
    expect(githubApp.plainIntro("word ".repeat(200)).length).toBeLessThanOrEqual(githubApp.README_INTRO_LENGTH);
    const slow = async (_url: string, init: RequestInit) => { expect(init.signal).toBeInstanceOf(AbortSignal); throw new DOMException("timed out", "TimeoutError"); };
    await expect(githubApp.githubUser(USER_TOKEN, slow as never)).rejects.toThrow("GitHub did not answer");
  });
});
