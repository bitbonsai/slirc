import "./fixture.ts";

import { createHash, createHmac, randomBytes } from "node:crypto";
import { beforeEach, describe, expect, mock, test } from "bun:test";

const created: string[] = [];
const posted: { channel: string; text: string }[] = [];
const grants = await import("../src/grants.ts");
mock.module("../src/grants.ts", () => ({
  ...grants,
  createChannel: async (channel: string, owner: string, visibility: string) => { created.push(`${channel} ${owner} ${visibility}`); },
  setChannelTopic: async () => {},
  purgeChannelHistory: async () => {},
  unregisterChannel: async () => {},
}));
const adminOps = await import("../src/admin-ops.ts");
mock.module("../src/admin-ops.ts", () => ({ ...adminOps, opAdmins: async () => {} }));
const notes = await import("../src/update-notes.ts");
mock.module("../src/update-notes.ts", () => ({ ...notes, postNote: async (channel: string, text: string) => { posted.push({ channel, text }); } }));

for (const name of ["GITHUB_APP_ID", "GITHUB_APP_SLUG", "GITHUB_APP_CLIENT_ID", "GITHUB_APP_CLIENT_SECRET", "GITHUB_APP_PRIVATE_KEY", "GITHUB_APP_WEBHOOK_SECRET"]) delete process.env[name];
process.env.IRC_CHANNEL = "#lobby";
const { db } = await import("../src/db.ts");
const { app } = await import("../src/server.ts");
const { setGithubFetch, settleConnects } = await import("../src/routes/github.ts");
const { resetRateLimits } = await import("../src/request-security.ts");
const githubApp = await import("../src/github-app.ts");
const connect = await import("../src/github-connect.ts");
const groups = await import("../src/channel-groups.ts");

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

type Fake = { user: Record<string, unknown>; installations: number[]; repos: Record<string, unknown>[]; readme: string | null; reposStatus: number; tokenStatus: number; tokenForm: boolean; redirect: string; gate?: Promise<void> };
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
  if (fake.gate) await fake.gate;
  if (fake.redirect) return new Response(null, { status: 302, headers: { Location: fake.redirect } });
  if (url === "https://github.com/login/oauth/access_token") {
    if (fake.tokenStatus !== 200) return Response.json({ error: "bad_verification_code" });
    return fake.tokenForm ? new Response(`access_token=${USER_TOKEN}&token_type=bearer`) : Response.json({ access_token: USER_TOKEN, token_type: "bearer" });
  }

  if (/^https:\/\/api\.github\.com\/repos\/[^/]+\/[^/]+\/readme$/.test(url)) return fake.readme === null ? Response.json({ message: "Not Found" }, { status: 404 }) : new Response(fake.readme);
  if (headers.Authorization !== `Bearer ${USER_TOKEN}`) return Response.json({ message: "Bad credentials" }, { status: 401 });
  if (url === "https://api.github.com/user") return Response.json(fake.user);
  if (url === "https://api.github.com/user/installations?per_page=100") return Response.json({ total_count: fake.installations.length, installations: fake.installations.map((id) => ({ id })) });
  if (url.startsWith("https://api.github.com/user/installations/77/repositories")) {
    const page = Number(new URL(url).searchParams.get("page") || 1);
    return fake.reposStatus === 200 ? Response.json({ total_count: fake.repos.length, repositories: fake.repos.slice((page - 1) * 100, page * 100) }) : Response.json({ message: "Not Found" }, { status: 404 });
  }
  return Response.json({ message: "Not Found" }, { status: 404 });
};

async function start(token = "ada-session"): Promise<string> {
  const response = await app.request("/api/github/connect", { method: "POST", headers: write(token, "X-Slirc-Groups"), body: "{}" });
  expect(response.status).toBe(200);
  const { url } = await response.json() as { url: string };
  const query = new URL(url).searchParams;
  expect(url.startsWith("https://github.com/login/oauth/authorize?")).toBe(true);
  expect(Object.fromEntries(query)).toEqual({ client_id: "Iv1.testclient", redirect_uri: "https://app.example.test/api/github/callback", state: query.get("state")! });
  return query.get("state")!;
}

const callback = async (state: string, token = "ada-session", query = "code=abc123") => {
  const response = await app.request(`/api/github/callback?${query}&state=${encodeURIComponent(state)}`, { headers: cookie(token) });
  await settleConnects();
  return response;
};
const result = async (token = "ada-session") => ((await (await app.request("/api/github/connect-result", { headers: cookie(token) })).json()) as any).result as { ok: boolean; message: string } | null;
async function attempt(token = "ada-session") {
  const response = await callback(await start(token), token);
  expect(response.status).toBe(302);
  return { ...(await result(token))!, location: response.headers.get("Location") };
}
const INSTALL = "https://github.com/apps/slirc-test/installations/new";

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
    expect(githubApp.authorizeUrl("x")).toBeNull();
    expect((await app.request("/api/github/connect", { method: "POST", headers: write("ada-session", "X-Slirc-Groups"), body: "{}" })).status).toBe(404);
    expect((await app.request("/api/github/callback?code=a&installation_id=1&state=b", { headers: cookie("ada-session") })).status).toBe(404);
    expect((await app.request("/api/github/connect-result", { headers: cookie("ada-session") })).status).toBe(404);
    expect((await app.request("/api/github/app-webhook", { method: "POST", body: "{}" })).status).toBe(404);
    expect(((await (await app.request("/auth/me", { headers: cookie("ada-session") })).json()) as any).githubConnect).toBe(false);
    expect(calls).toEqual([]);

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

    expect(JSON.stringify(db.query("SELECT * FROM github_connect_states").all())).not.toContain(state);
    expect((await attempt()).ok).toBe(true);

    for (const bad of [state, "A".repeat(43)]) {
      const calledBefore = calls.length;
      await callback(bad);
      expect((await result())!.message).toContain("expired or was already used");
      expect(calls.length).toBe(calledBefore);
    }

    const before = calls.length;
    const response = await app.request("/api/github/callback?code=abc123&installation_id=77&setup_action=install", { headers: cookie("ada-session") });
    expect(response.headers.get("Location")).toBe("/channels");
    expect((await result())!.message).toContain("press Connect a GitHub repo once more");
    expect(calls.length).toBe(before);

    for (const other of ["eve-session", "ada-other-session"]) {
      const mine = await start();
      await callback(mine, other);
      expect((await result(other))!.message).toContain("expired or was already used");
      await callback(mine);
      expect((await result())!.ok).toBe(false);
    }

    expect(connect.takeConnectState(connect.newConnectState("acct", "sess", 1_000).state, "acct", "sess", 1_000 + connect.STATE_TTL_MS + 1)).toBe(false);
    const fresh = connect.newConnectState("acct", "sess", 1_000);
    expect(connect.takeConnectState(fresh.state, "acct", "sess", 2_000)).toBe(true);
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
      expect(outcome).toMatchObject({ location: "/channels", install: INSTALL });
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
    expect((await attempt()).install).toBe(INSTALL);
    fake.repos = [repo({ full_name: "squidowl/second" })];
    expect((await attempt("eve-session")).ok).toBe(true);
    fake.repos = [repo({ full_name: "squidowl/third" })];
    expect((await attempt()).message).toContain("up to 2 repositories");
  });
});

describe("the project", () => {
  test("a good repository goes live with six channels for that member, and the token is kept nowhere", async () => {
    const outcome = await attempt();
    expect(outcome).toEqual({ ok: true, message: "squidowl/halloy is live. Its channels are in your sidebar.", slug: "halloy", repo: "squidowl/halloy", live: true, badge: true, location: "/channels" });
    expect(await result()).toBeNull();
    const row = db.query("SELECT slug, name, description, repo_full_name, icon_url, readme_intro, github_owner_id, github_login, status FROM channel_groups").get();
    expect(row).toEqual({
      slug: "halloy", name: "halloy", description: "An IRC client <b>in</b> Rust", repo_full_name: "squidowl/halloy", icon_url: "",
      readme_intro: "", github_owner_id: "4242", github_login: "casperstorm", status: "active",
    });
    expect(created).toEqual(["#halloy-general ada workspace", "#halloy-feedback ada workspace", "#halloy-issues ada workspace", "#halloy-prs ada workspace", "#halloy-discussions ada workspace", "#halloy-releases ada workspace"]);

    expect(calls.map((call) => call.url.replace(/\?.*/, ""))).toEqual([
      "https://github.com/login/oauth/access_token", "https://api.github.com/user", "https://api.github.com/user/installations", "https://api.github.com/user/installations/77/repositories", "https://api.github.com/repos/squidowl/halloy/readme",
    ]);
    const sent = JSON.parse(calls[0]!.body);

    expect(sent).toEqual({ client_id: "Iv1.testclient", client_secret: CLIENT_SECRET, code: "abc123", redirect_uri: "https://app.example.test/api/github/callback" });
    const stored = JSON.stringify([db.query("SELECT * FROM channel_groups").all(), db.query("SELECT * FROM meta").all(), db.query("SELECT * FROM github_connect_states").all()]);
    for (const secret of [USER_TOKEN, CLIENT_SECRET, "abc123"]) expect(stored).not.toContain(secret);

    expect(((await (await app.request("/auth/me", { headers: cookie("ada-session") })).json()) as any).channelGroups[0]).toMatchObject({ slug: "halloy", canManage: true });
    const legacy = await app.request("/g/halloy");
    expect(legacy.status).toBe(302);
    expect(legacy.headers.get("location")).toBe("/#halloy-general");
  });

  test("a taken name gets a digit, and an existing channel is never taken over", async () => {
    db.query("INSERT INTO channels (channel, owner, visibility, created_at) VALUES ('#halloy-issues', 'eve', 'workspace', 1)").run();
    expect((await attempt()).ok).toBe(true);
    expect(groups.channelGroups().map((group) => group.slug)).toEqual(["halloy2"]);
    expect(await connect.freeGroupSlug("My.Cool_Project-With-A-Long-Name")).toBe("my-cool-project");
    expect(await connect.freeGroupSlug("dm")).toBe("dm2");
    expect(await connect.freeGroupSlug("...")).toBeNull();
  });

  test("an admin sees who connected it, and members never do", async () => {
    await attempt();
    expect((await app.request("/api/admin/groups", { headers: cookie("ada-session") })).status).toBe(403);
    const listed = ((await (await adminCall("GET", "/api/admin/groups", undefined)).json()) as any).groups[0];
    expect(listed).toMatchObject({ slug: "halloy", status: "active", repo: "squidowl/halloy", githubId: "4242", githubLogin: "casperstorm", requestedBy: "ada" });
    expect(listed.channels.find((channel: any) => channel.name === "issues")).toMatchObject({ heading: "Issues from squidowl/halloy, posted here as they change.", link: "https://github.com/squidowl/halloy/issues" });

    const mine = ((await (await app.request("/auth/me", { headers: cookie("eve-session") })).json()) as any).channelGroups[0];
    expect(mine.slug).toBe("halloy");
    expect(JSON.stringify(mine)).not.toContain("casperstorm");
    expect(((await (await app.request("/api/groups/halloy/public")).json()) as any).group.description).toBe("An IRC client <b>in</b> Rust");
  });

  test("with several repositories, the page offers the ones allowed, and a pick becomes the project", async () => {
    fake.repos = [repo({ pushed_at: "2026-01-01T00:00:00Z" }), repo({ full_name: "squidowl/other", description: "Another one", pushed_at: "2026-11-01T00:00:00Z" }), repo({ full_name: "squidowl/fork", fork: true })];
    const outcome = await attempt() as any;

    expect(outcome).toMatchObject({ ok: false, message: "Pick the repository for your project.", pick: [
      { name: "other", fullName: "squidowl/other", description: "Another one", pushedAt: "2026-11-01T00:00:00.000Z" },
      { name: "halloy", fullName: "squidowl/halloy", description: "An IRC client <b>in</b> Rust", pushedAt: "2026-01-01T00:00:00.000Z" },
    ] });

    expect(calls.some((call) => call.url.endsWith("/readme"))).toBe(false);
    expect(groups.channelGroups()).toEqual([]);
    const pick = (repoName: string, token = "ada-session") => app.request("/api/github/connect/pick", { method: "POST", headers: write(token, "X-Slirc-Groups"), body: JSON.stringify({ repo: repoName }) });

    expect(((await (await pick("squidowl/fork")).json()) as any).result).toEqual({ ok: false, message: "Pick one of the repositories listed." });
    expect(((await (await pick("squidowl/other", "eve-session")).json()) as any).result.ok).toBe(false);

    fake.readme = null;
    expect(((await (await pick("squidowl/other")).json()) as any).result).toEqual({ ok: false, message: "squidowl/other needs a README before it can be connected." });
    fake.readme = "# Other";
    const chosen = ((await (await pick("SQUIDOWL/other")).json()) as any).result;
    expect(chosen).toMatchObject({ ok: true, slug: "other" });
    expect(groups.channelGroup("other")).toMatchObject({ repo: "squidowl/other", status: "active" });

    expect(((await (await pick("squidowl/halloy")).json()) as any).result.message).toContain("expired");
  });

  test("while GitHub is still answering, the result says pending, then hands the outcome over once", async () => {
    let open = () => {};
    const state = await start();
    fake.gate = new Promise<void>((done) => { open = done; });
    const back = await app.request(`/api/github/callback?code=abc123&state=${state}`, { headers: cookie("ada-session") });
    expect(back.headers.get("Location")).toBe("/channels");
    expect(await (await app.request("/api/github/connect-result", { headers: cookie("ada-session") })).json()).toEqual({ result: null, pending: true });
    open(); fake.gate = undefined;
    await settleConnects();
    expect((await result())!.ok).toBe(true);
    expect(await result()).toBeNull();
  });

  test("every page of an installation's repositories is read, up to a thousand", async () => {
    const many = (count: number) => Array.from({ length: count }, (_, n) => repo({ full_name: `squidowl/repo-${n}` }));
    fake.repos = many(250);
    expect(await githubApp.installationRepos(USER_TOKEN, "77", fakeFetch as never)).toHaveLength(250);
    expect(calls.filter((call) => call.url.includes("/repositories")).map((call) => new URL(call.url).searchParams.get("page"))).toEqual(["1", "2", "3"]);
    calls.length = 0;
    fake.repos = many(1_500);
    expect(await githubApp.installationRepos(USER_TOKEN, "77", fakeFetch as never)).toHaveLength(1_000);
    expect(calls.filter((call) => call.url.includes("/repositories"))).toHaveLength(10);
  });

  test("a live project's badge is the dark 'chat on Slirc' SVG; a suspended or private one has none", async () => {
    await attempt();
    const response = await app.request("/api/groups/halloy/badge");
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("public, max-age=300");
    expect(response.headers.get("Content-Type")).toMatch(/^image\/svg\+xml/);
    const body = await response.text();
    expect(body).toStartWith("<svg ");
    expect(body).toContain('fill="#161b22"');
    expect(body).toContain('fill="#62f6a7"');
    expect(body).toContain("chat on Slirc");

    await app.request("/api/groups/halloy/join", { method: "POST", headers: write("eve-session", "X-Slirc-Groups"), body: "{}" });
    expect(await (await app.request("/api/groups/halloy/badge")).text()).toBe(body);
    expect(((await (await manage("ada-session", "GET", "/api/groups/halloy/manage")).json()) as any).group.badge).toBe(true);
    process.env.SLIRC_MODE = "private_workspace";
    try { expect((await app.request("/api/groups/halloy/badge")).status).toBe(404); } finally { process.env.SLIRC_MODE = "public_playground"; }
    await adminCall("PATCH", "/api/admin/groups/halloy", { status: "suspended" });
    expect((await app.request("/api/groups/halloy/badge")).status).toBe(404);
  });

  test("live projects are listed for anyone, and the projects page escapes what they say", async () => {
    expect(((await (await app.request("/api/groups")).json()) as any).projects).toEqual([]);
    await attempt();

    groups.updateGroup("halloy", { name: "Halloy <script>", description: "IRC & more" });
    const listed = ((await (await app.request("/api/groups")).json()) as any).projects;
    expect(listed).toEqual([{ slug: "halloy", name: "Halloy <script>", description: "IRC & more", repo: "squidowl/halloy", website: "", iconUrl: "", memberCount: 1, url: "/#halloy-general" }]);
    const page = await app.request("/projects");
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain('<a href="/#halloy-general">');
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

  test("delete removes it; with block, the repository and the GitHub account cannot come back", async () => {
    await attempt();
    expect((await adminCall("DELETE", "/api/admin/groups/halloy", { block: true })).status).toBe(204);
    expect(groups.channelGroup("halloy")).toBeNull();
    expect(db.query("SELECT kind, value FROM group_blocklist ORDER BY kind").all()).toEqual([{ kind: "github_user", value: "4242" }, { kind: "repo", value: "squidowl/halloy" }]);
    expect((await attempt()).message).toBe("This repository can't be connected here.");

    fake.repos = [repo({ full_name: "squidowl/other" })];
    expect((await attempt()).message).toBe("This repository can't be connected here.");
    fake.repos = [repo({ full_name: "SquidOwl/Halloy" })]; fake.user = { ...fake.user, id: 99, login: "someone" };
    expect((await attempt()).message).toBe("This repository can't be connected here.");

    db.exec("DELETE FROM group_blocklist");
    await attempt();
    expect((await adminCall("DELETE", "/api/admin/groups/halloy", {})).status).toBe(204);
    expect((await attempt()).ok).toBe(true);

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
    await attempt();
    expect((await deliver("issues", issue, { signature: sign(JSON.stringify(issue), "wrong-secret") })).status).toBe(401);
    expect((await deliver("issues", issue, { signature: "" })).status).toBe(401);
    expect((await deliver("issues", issue, { signature: "sha256=zz" })).status).toBe(401);
    expect(posted).toEqual([]);
    const response = await deliver("issues", issue, { id: "delivery-1" });
    expect(response.status).toBe(202);
    expect(posted).toEqual([{ channel: "#halloy-issues", text: "Issue #12 opened by octocat in squidowl/halloy: Crash on start\nhttps://github.com/squidowl/halloy/issues/12" }]);

    expect((await deliver("issues", issue, { id: "delivery-1" })).status).toBe(200);
    expect(posted).toHaveLength(1);
  });

  test("each event goes to its channel", async () => {
    await attempt();
    await deliver("pull_request", { action: "closed", repository, pull_request: { number: 7, title: "Fix crash", merged: true, user: { login: "ada" } } });
    await deliver("discussion", { action: "created", repository, discussion: { number: 3, title: "Roadmap?", html_url: "https://github.com/squidowl/halloy/discussions/3", user: { login: "bob" } } });
    await deliver("release", { action: "published", repository, release: { tag_name: "v1.2.0", name: "Spring release", html_url: "https://github.com/squidowl/halloy/releases/tag/v1.2.0", author: { login: "casperstorm" } } });
    expect(posted).toEqual([
      { channel: "#halloy-prs", text: "Pull request #7 merged by ada in squidowl/halloy: Fix crash\nhttps://github.com/squidowl/halloy/pull/7" },
      { channel: "#halloy-discussions", text: "Discussion #3 opened by bob in squidowl/halloy: Roadmap?\nhttps://github.com/squidowl/halloy/discussions/3" },
      { channel: "#halloy-releases", text: "Release v1.2.0 published by casperstorm in squidowl/halloy: Spring release\nhttps://github.com/squidowl/halloy/releases/tag/v1.2.0" },
    ]);
    posted.length = 0;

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
    await adminCall("PATCH", "/api/admin/groups/halloy", { status: "suspended" });
    expect((await deliver("issues", issue)).status).toBe(202);
    expect((await deliver("issues", { ...issue, repository: { full_name: "someone/else" } })).status).toBe(202);
    expect(posted).toEqual([]);

    await adminCall("PATCH", "/api/admin/groups/halloy", { status: "active" });
    await manage("ada-session", "PUT", "/api/groups/halloy/channels/issues", { on: false });
    expect((await deliver("issues", issue)).status).toBe(202);
    expect(posted).toEqual([]);
  });

  test("release news falls back to #general when the group has no releases channel", async () => {
    await attempt();
    expect((await manage("ada-session", "PUT", "/api/groups/halloy/channels/releases", { on: false })).status).toBe(200);
    const release = { action: "published", repository, release: { tag_name: "v3.0.0", name: "Big one", html_url: "https://github.com/squidowl/halloy/releases/tag/v3.0.0", author: { login: "ada" } } };
    expect((await deliver("release", release)).status).toBe(202);
    expect(posted).toEqual([{ channel: "#halloy-general", text: "Release v3.0.0 published by ada in squidowl/halloy: Big one\nhttps://github.com/squidowl/halloy/releases/tag/v3.0.0" }]);
  });

  test("the maintainer switches a channel off and on, and its events are dropped while it's off", async () => {
    await attempt();
    const me = ((await (await app.request("/auth/me", { headers: cookie("ada-session") })).json()) as any).channelGroups[0];
    expect(me.canManage).toBe(true);
    expect(((await (await app.request("/auth/me", { headers: cookie("eve-session") })).json()) as any).channelGroups[0].canManage).toBe(false);
    expect((await manage("eve-session", "GET", "/api/groups/halloy/manage")).status).toBe(404);
    expect((await manage("eve-session", "PUT", "/api/groups/halloy/channels/issues", { on: false })).status).toBe(404);

    const view = ((await (await manage("ada-session", "GET", "/api/groups/halloy/manage")).json()) as any).group;
    expect(view.channels.map((row: any) => [row.name, row.on])).toEqual([["general", true], ["feedback", true], ["issues", true], ["prs", true], ["discussions", true], ["releases", true]]);

    const off = await manage("ada-session", "PUT", "/api/groups/halloy/channels/issues", { on: false });
    expect(off.status).toBe(200);
    expect(((await off.json()) as any).group.channels.find((row: any) => row.name === "issues")).toMatchObject({ on: false, defaultHeading: "Issues from squidowl/halloy, posted here as they change." });

    expect(db.query("SELECT channel FROM channels WHERE channel = '#halloy-issues'").get()).toEqual({ channel: "#halloy-issues" });
    expect((await deliver("issues", issue)).status).toBe(202);
    expect(posted).toEqual([]);

    created.length = 0;
    expect((await manage("ada-session", "PUT", "/api/groups/halloy/channels/issues", { on: true })).status).toBe(200);
    expect(created).toEqual([]);
    await deliver("issues", issue);
    expect(posted.map((item) => item.channel)).toEqual(["#halloy-issues"]);

    expect((await manage("ada-session", "PUT", "/api/groups/halloy/channels/-bad", { on: true })).status).toBe(400);
    expect((await manage("ada-session", "PUT", "/api/groups/halloy/channels/prs", { on: "yes" })).status).toBe(400);

    expect((await app.request("/api/groups/halloy/channels/prs", { method: "PUT", headers: { ...cookie("ada-session"), "Content-Type": "application/json" }, body: JSON.stringify({ on: false }) })).status).toBe(403);
  });

  test("the maintainer never takes over a channel someone else made under the group's name", async () => {
    await attempt();
    await manage("ada-session", "PUT", "/api/groups/halloy/channels/prs", { on: false });
    db.query("UPDATE channels SET owner = 'eve' WHERE channel = '#halloy-prs'").run();
    const response = await manage("ada-session", "PUT", "/api/groups/halloy/channels/prs", { on: true });
    expect(response.status).toBe(409);
    expect(((await response.json()) as any).error).toContain("belongs to someone else");

    expect((await app.request("/api/groups/halloy/channels/prs", { method: "PUT", headers: write("admin-session", "X-Slirc-Groups"), body: JSON.stringify({ on: true }) })).status).toBe(200);
  });

  test("the maintainer writes a heading, and empty fields go back to the default", async () => {
    await attempt();
    const saved = await manage("ada-session", "PATCH", "/api/groups/halloy/channels/general", { heading: "Say hi.", link: "halloy.example" });
    expect(((await saved.json()) as any).group.channels[0]).toMatchObject({ heading: "Say hi.", link: "https://halloy.example", written: true });
    expect((await manage("ada-session", "PATCH", "/api/groups/halloy/channels/general", { heading: "two\nlines" })).status).toBe(400);
    expect((await manage("ada-session", "PATCH", "/api/groups/halloy/channels/general", { link: "javascript:alert(1)" })).status).toBe(400);
    const back = await manage("ada-session", "PATCH", "/api/groups/halloy/channels/general", { heading: "", link: "" });
    expect(((await back.json()) as any).group.channels[0]).toMatchObject({ heading: "General chat about squidowl/halloy.", written: false });
    await manage("ada-session", "PUT", "/api/groups/halloy/channels/feedback", { on: false });
    expect((await manage("ada-session", "PATCH", "/api/groups/halloy/channels/feedback", { heading: "x" })).status).toBe(404);
  });

  test("the maintainer adds custom channels up to the limit, auto-joins project members, edits headings, and toggles them off and back on", async () => {
    await attempt();
    await app.request("/api/groups/halloy/join", { method: "POST", headers: write("eve-session", "X-Slirc-Groups"), body: "{}" });
    db.query("INSERT OR IGNORE INTO accounts (nick, email, role, kind, owner, verified_at, created_at) VALUES ('eve-agent', 'eve-agent@example.com', 'member', 'agent', 'eve', 1, 1)").run();
    db.query("INSERT OR IGNORE INTO channel_members (channel, nick) VALUES ('#halloy-general', 'eve-agent')").run();

    created.length = 0;
    const added = await manage("ada-session", "PUT", "/api/groups/halloy/channels/dev", { on: true });
    expect(added.status).toBe(200);
    const devRow = ((await added.json()) as any).group.channels.find((row: any) => row.name === "dev");
    expect(devRow).toMatchObject({ name: "dev", channel: "#halloy-dev", on: true, heading: "", link: "", defaultHeading: "", defaultLink: "", written: false });
    expect(created).toEqual(["#halloy-dev ada workspace"]);
    const devMembers = (db.query("SELECT nick FROM channel_members WHERE channel = '#halloy-dev' ORDER BY nick").all() as { nick: string }[]).map((row) => row.nick);
    expect(devMembers).toEqual(["ada", "eve"]);

    const headed = await manage("ada-session", "PATCH", "/api/groups/halloy/channels/dev", { heading: "Core development.", link: "halloy.example/dev" });
    expect(headed.status).toBe(200);
    expect(((await headed.json()) as any).group.channels.find((row: any) => row.name === "dev")).toMatchObject({ heading: "Core development.", link: "https://halloy.example/dev", written: true });

    const off = await manage("ada-session", "PUT", "/api/groups/halloy/channels/dev", { on: false });
    expect(off.status).toBe(200);
    expect(((await off.json()) as any).group.channels.some((row: any) => row.name === "dev")).toBe(false);
    expect(db.query("SELECT channel FROM channels WHERE channel = '#halloy-dev'").get()).toEqual({ channel: "#halloy-dev" });

    created.length = 0;
    expect((await manage("ada-session", "PUT", "/api/groups/halloy/channels/dev", { on: true })).status).toBe(200);
    expect(created).toEqual([]);

    for (const extra of ["design", "docs", "help", "plugins", "themes"]) {
      expect((await manage("ada-session", "PUT", `/api/groups/halloy/channels/${extra}`, { on: true })).status).toBe(200);
    }
    const over = await manage("ada-session", "PUT", "/api/groups/halloy/channels/extra", { on: true });
    expect(over.status).toBe(409);
    expect(((await over.json()) as any).error).toContain("up to 12 channels");
    expect((await manage("ada-session", "PUT", `/api/groups/halloy/channels/${"x".repeat(30)}`, { on: true })).status).toBe(400);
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
