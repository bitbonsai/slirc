import "./fixture.ts";

import { randomBytes } from "node:crypto";
import { beforeEach, describe, expect, test } from "bun:test";

// Signing in with GitHub. GitHub is a fake fetch and Ergo's registration is stubbed, so this proves
// the state, the email rule and the account it picks, not the real App.
for (const name of ["GITHUB_APP_ID", "GITHUB_APP_SLUG", "GITHUB_APP_CLIENT_ID", "GITHUB_APP_CLIENT_SECRET", "GITHUB_APP_PRIVATE_KEY", "GITHUB_APP_WEBHOOK_SECRET"]) delete process.env[name];
const { db } = await import("../src/db.ts");
const { app } = await import("../src/server.ts");
const { setGithubFetch } = await import("../src/routes/github.ts");
const { resetRateLimits } = await import("../src/request-security.ts");

const CLIENT_SECRET = randomBytes(20).toString("hex");
const USER_TOKEN = `ghu_${randomBytes(18).toString("hex")}`;
Object.assign(process.env, { GITHUB_APP_SLUG: "slirc-test", GITHUB_APP_CLIENT_ID: "Iv1.testclient", GITHUB_APP_CLIENT_SECRET: CLIENT_SECRET });

let emails: unknown[] = [];
setGithubFetch((async (url: string, init: RequestInit) => {
  const headers = init.headers as Record<string, string>;
  if (url === "https://github.com/login/oauth/access_token") return Response.json({ access_token: USER_TOKEN, token_type: "bearer" });
  if (headers.Authorization !== `Bearer ${USER_TOKEN}`) return Response.json({ message: "Bad credentials" }, { status: 401 });
  if (url === "https://api.github.com/user") return Response.json({ id: 4242, login: "casperstorm", created_at: "2020-01-01T00:00:00Z" });
  if (url.startsWith("https://api.github.com/user/emails")) return Response.json(emails);
  return Response.json({ message: "Not Found" }, { status: 404 });
}) as never);

// Every cookie the response sets, by name.
function cookiesOf(response: Response): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of response.headers.getSetCookie()) { const [pair] = line.split(";"); const at = pair!.indexOf("="); out[pair!.slice(0, at)] = decodeURIComponent(pair!.slice(at + 1)); }
  return out;
}

// Start at /auth/github and come back to the callback in the same browser, as GitHub would send it.
async function signIn(next = "/g/halloy", options: { otherBrowser?: boolean } = {}) {
  const start = await app.request(`/auth/github?next=${encodeURIComponent(next)}`);
  expect(start.status).toBe(302);
  const state = new URL(start.headers.get("Location")!).searchParams.get("state")!;
  const trip = cookiesOf(start);
  const cookie = options.otherBrowser ? "slirc_gh=someone-else" : `slirc_gh=${trip.slirc_gh}; slirc_gh_next=${encodeURIComponent(trip.slirc_gh_next!)}`;
  const back = await app.request(`/api/github/callback?code=abc123&state=${encodeURIComponent(state)}`, { headers: { Cookie: cookie } });
  return { back, cookies: cookiesOf(back), location: back.headers.get("Location") };
}

const sessions = (nick: string) => (db.query("SELECT COUNT(*) AS n FROM sessions WHERE nick = ?").get(nick) as { n: number }).n;

beforeEach(() => {
  resetRateLimits();
  db.query("DELETE FROM sessions").run();
  db.query("DELETE FROM github_connect_states").run();
  db.query("DELETE FROM accounts WHERE nick <> 'bitbonsai'").run();
  db.query("INSERT INTO accounts (nick, email, account_id, role, kind, verified_at, created_at) VALUES ('ada', 'ada@example.com', 'ada-id', 'member', 'human', 1, 1)").run();
  emails = [{ email: "ADA@example.com", primary: true, verified: true }, { email: "other@example.com", primary: false, verified: true }];
});

describe("signing in with GitHub", () => {
  test("a verified primary email signs in to the account that already has it, and goes where it started", async () => {
    const { location, cookies } = await signIn();
    expect(location).toBe("/g/halloy");
    expect(cookies.slirc_session).toBeTruthy();
    expect(sessions("ada")).toBe(1);
    expect(db.query("SELECT nick FROM accounts WHERE email = 'ada@example.com' COLLATE NOCASE").all()).toEqual([{ nick: "ada" }]);
    // The token was used and dropped: nothing stored holds it.
    expect(JSON.stringify([db.query("SELECT * FROM accounts").all(), db.query("SELECT * FROM sessions").all(), db.query("SELECT * FROM meta").all()])).not.toContain(USER_TOKEN);
  });

  test("an unverified primary email is refused, even when another address on GitHub is verified", async () => {
    emails = [{ email: "ada@example.com", primary: true, verified: false }, { email: "other@example.com", primary: false, verified: true }];
    const { location, cookies } = await signIn();
    expect(location).toBe("/g/halloy");
    expect(cookies.slirc_session).toBeUndefined();
    expect(sessions("ada")).toBe(0);
    expect(cookies.slirc_gh_error).toContain("isn't verified");
    // The sign-in card reads the reason once.
    const me = await (await app.request("/auth/me", { headers: { Cookie: `slirc_gh_error=${encodeURIComponent(cookies.slirc_gh_error!)}` } })).json() as any;
    expect(me).toMatchObject({ authenticated: false, githubSignIn: true });
    expect(me.githubError).toContain("isn't verified");
  });

  test("no primary email at all is refused the same way", async () => {
    emails = [{ email: "ada@example.com", primary: false, verified: true }];
    const { cookies } = await signIn();
    expect(cookies.slirc_session).toBeUndefined();
    expect(cookies.slirc_gh_error).toContain("isn't verified");
  });

  test("an unverified account with that email is verified by GitHub and signed in", async () => {
    db.query("UPDATE accounts SET verified_at = NULL, provisional_expires_at = ? WHERE nick = 'ada'").run(Date.now() + 60_000);
    const { cookies } = await signIn();
    expect(cookies.slirc_session).toBeTruthy();
    expect((db.query("SELECT verified_at FROM accounts WHERE nick = 'ada'").get() as { verified_at: number | null }).verified_at).toBeGreaterThan(0);
  });

  test("an agent or bot email never signs in with GitHub", async () => {
    db.query("UPDATE accounts SET kind = 'agent' WHERE nick = 'ada'").run();
    const { cookies } = await signIn();
    expect(cookies.slirc_session).toBeUndefined();
    expect(sessions("ada")).toBe(0);
  });

  test("the state works once, and only in the browser that started it", async () => {
    expect((await signIn("/", { otherBrowser: true })).cookies.slirc_session).toBeUndefined();
    expect(sessions("ada")).toBe(0);
    const start = await app.request("/auth/github");
    const state = new URL(start.headers.get("Location")!).searchParams.get("state")!;
    const cookie = `slirc_gh=${cookiesOf(start).slirc_gh}`;
    expect(cookiesOf(await app.request(`/api/github/callback?code=abc123&state=${state}`, { headers: { Cookie: cookie } })).slirc_session).toBeTruthy();
    expect(cookiesOf(await app.request(`/api/github/callback?code=abc123&state=${state}`, { headers: { Cookie: cookie } })).slirc_session).toBeUndefined();
  });

  test("a private workspace lets in only the accounts it has", async () => {
    emails = [{ email: "new@example.com", primary: true, verified: true }];
    process.env.SLIRC_MODE = "private_workspace";
    try {
      const { cookies } = await signIn();
      expect(cookies.slirc_session).toBeUndefined();
      expect(cookies.slirc_gh_error).toContain("No account here uses new@example.com");
      expect(db.query("SELECT 1 FROM accounts WHERE email = 'new@example.com'").get()).toBeNull();
    } finally { process.env.SLIRC_MODE = "public_playground"; }
  });

  test("GitHub is told to come back to this instance's configured address, whatever Host the request names", async () => {
    const start = await app.request("https://evil.example/auth/github", { headers: { Host: "evil.example" } });
    expect(new URL(start.headers.get("Location")!).searchParams.get("redirect_uri")).toBe("https://app.example.test/api/github/callback");
  });

  test("in the Mac or iOS app, the sheet gets the code back and the web view finishes the sign-in once", async () => {
    const origin = "https://app.example.test";
    const start = await app.request("/auth/github/start", { method: "POST", headers: { Origin: origin, "Content-Type": "application/json", "X-Slirc-Github": "1" }, body: JSON.stringify({ next: "/g/halloy", native: true }) });
    expect(start.status).toBe(200);
    const { url } = await start.json() as { url: string };
    const state = new URL(url).searchParams.get("state")!;
    const trip = cookiesOf(start);
    // The system sheet has none of the app's cookies: it is sent back to the app, and nothing is spent.
    const sheet = await app.request(`/api/github/callback?code=abc123&state=${state}`);
    expect(sheet.status).toBe(302);
    expect(sheet.headers.get("Location")).toBe(`slirc-auth://github?code=abc123&state=${state}`);
    expect(cookiesOf(sheet).slirc_session).toBeUndefined();
    // The web view opens the callback with its own cookies.
    const cookie = `slirc_gh=${trip.slirc_gh}; slirc_gh_next=${encodeURIComponent(trip.slirc_gh_next!)}`;
    const finish = await app.request(`/api/github/callback?code=abc123&state=${state}&in_app=1`, { headers: { Cookie: cookie } });
    expect(finish.headers.get("Location")).toBe("/g/halloy");
    expect(cookiesOf(finish).slirc_session).toBeTruthy();
    expect(cookiesOf(await app.request(`/api/github/callback?code=abc123&state=${state}&in_app=1`, { headers: { Cookie: cookie } })).slirc_session).toBeUndefined();
    // A refused GitHub page goes back to the app too, so the sheet closes.
    const again = await (await app.request("/auth/github/start", { method: "POST", headers: { Origin: origin, "Content-Type": "application/json", "X-Slirc-Github": "1" }, body: JSON.stringify({ native: true }) })).json() as { url: string };
    const denied = await app.request(`/api/github/callback?error=access_denied&state=${new URL(again.url).searchParams.get("state")}`);
    expect(denied.headers.get("Location")).toStartWith("slirc-auth://github?state=");
    expect(denied.headers.get("Location")).toContain("error=access_denied");
  });

  test("the app's start needs this site's own request, and a browser trip never goes to the app", async () => {
    expect((await app.request("/auth/github/start", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).status).toBe(403);
    const start = await app.request("/auth/github");
    const state = new URL(start.headers.get("Location")!).searchParams.get("state")!;
    const back = await app.request(`/api/github/callback?code=abc123&state=${state}`, { headers: { Cookie: `slirc_gh=${cookiesOf(start).slirc_gh}` } });
    expect(back.headers.get("Location")).toBe("/");
    expect(cookiesOf(back).slirc_session).toBeTruthy();
  });

  test("a next that isn't a path on this site is dropped", async () => {
    expect((await signIn("https://evil.example/x")).location).toBe("/");
  });
});
