import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { randomBytes } from "node:crypto";
import { sameOriginJson, sessionOrBearer, verifiedHuman, currentUser, sessionCookie, completeFirstVerification, startSession } from "../http/session.ts";
import { appError } from "../http/common.ts";
import { createLimiter, peerKey } from "../request-security.ts";
import { db } from "../db.ts";
import { groupApproval, slircMode } from "../config.ts";
import { accountByEmail, provisionAccount, validEmail } from "../accounts.ts";
import { isValidNext } from "../rooms.ts";
import { sendOnboarding } from "../http/onboarding.ts";
import { onboardingDestination } from "../onboarding.ts";
import { GithubError, authorizeUrl, exchangeCode, githubAppEnabled, githubPrimaryEmail, githubUser, installUrl, type GithubFetch } from "../github-app.ts";
import { activateGroup, publicGroup } from "./channel-groups.ts";
import { connectPicked, connectRepository, connectStateKind, newConnectState, newSignInState, takeConnectState } from "../github-connect.ts";

export const github = new Hono();

// Connecting a GitHub repository (github-connect.ts). Every route is not found while the GitHub
// App is not configured, so an instance without one shows and answers nothing new.
const connectLimit = createLimiter({ limit: 10, windowMs: 60 * 60_000 });

// Tests answer GitHub's side here; production uses the real fetch.
let fetcher: GithubFetch | undefined;
export function setGithubFetch(next: GithubFetch | undefined): void { fetcher = next; }

// The outcome of the last trip to GitHub, kept for the member until their page reads it once.
const resultKey = (accountId: string) => `github-connect:${accountId}`;
function saveResult(accountId: string, result: { ok: boolean; message: string; slug?: string; badge?: boolean; pick?: string[] }): void {
  db.query("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(resultKey(accountId), JSON.stringify(result));
}

// Step one: a state bound to this session, and GitHub's authorize page to take it to.
github.post("/api/github/connect", bodyLimit({ maxSize: 1_024 }), async (c) => {
  c.header("Cache-Control", "no-store");
  if (!githubAppEnabled()) return c.json({ error: "not found" }, 404);
  const account = verifiedHuman(c);
  if (!account) return c.json({ error: "verified account required" }, currentUser(c) ? 403 : 401);
  if (!sameOriginJson(c, "X-Slirc-Groups")) return c.json({ error: "same-origin request required" }, 403);
  if (!connectLimit.check(account.id)) return c.json({ error: "Too many tries. Wait an hour and connect again." }, 429);
  const body = await c.req.json().catch(() => ({})) as Record<string, unknown>;
  const { state, challenge } = newConnectState(account.id, sessionOrBearer(c)?.token ?? "", Date.now(), body.native === true);
  return c.json({ url: authorizeUrl(state, challenge) });
});

// Signing in with GitHub. GitHub's verified primary email finds the Slirc account, so a person who
// signed up by email and later taps GitHub is the same account. An address GitHub has not
// verified is refused: anyone can type any address into GitHub. On the public playground an
// unknown address gets a new account named after the GitHub login, as email sign-up would; a
// private workspace only lets in accounts it already has. Only people sign in this way, never an
// agent or bot.
const signInLimit = createLimiter({ limit: 20, windowMs: 60 * 60_000 });
const SIGNIN_COOKIE = "slirc_gh";
const NEXT_COOKIE = "slirc_gh_next";
// Why the last GitHub sign-in failed, for the sign-in card. /auth/me hands it over once.
export const SIGNIN_ERROR_COOKIE = "slirc_gh_error";
const tripCookie = { ...sessionCookie, path: "/api/github", maxAge: 15 * 60 };

export type GithubSignIn = { ok: true; nick: string; firstVerification: boolean } | { ok: false; reason: string };

export async function githubSignIn(input: { code: string; verifier: string; fetcher?: GithubFetch }): Promise<GithubSignIn> {
  try {
    const token = await exchangeCode(input.code, input.verifier, input.fetcher);
    const user = await githubUser(token, input.fetcher);
    const primary = await githubPrimaryEmail(token, input.fetcher);
    if (!primary || !primary.verified || !validEmail(primary.email)) {
      return { ok: false, reason: "Your primary email on GitHub isn't verified. Verify it on GitHub, or sign in with email." };
    }
    let account = accountByEmail(primary.email);
    if (account && account.kind !== "human") return { ok: false, reason: "That email can't sign in with GitHub. Sign in with email instead." };
    if (!account) {
      if (slircMode() !== "public_playground") return { ok: false, reason: `No account here uses ${primary.email}. Ask an admin for an invite.` };
      account = await provisionAccount(user.login, primary.email);
    }
    // GitHub has verified the mailbox, which is what the emailed link proves.
    const firstVerification = !account.verifiedAt;
    if (firstVerification) completeFirstVerification(account.nick);
    return { ok: true, nick: account.nick, firstVerification };
  } catch (error) {
    if (error instanceof GithubError) return { ok: false, reason: error.message };
    // provisionAccount explains a removed or reserved address in words.
    if (error instanceof Error && /removed|reserved/i.test(error.message)) return { ok: false, reason: error.message };
    throw error;
  }
}

// Binds a new sign-in to this browser's cookies and returns GitHub's page for it.
function beginSignIn(c: any, next: string, native: boolean): string {
  const nonce = randomBytes(32).toString("base64url");
  const { state, challenge } = newSignInState(nonce, Date.now(), native);
  setCookie(c, SIGNIN_COOKIE, nonce, tripCookie);
  setCookie(c, NEXT_COOKIE, next, tripCookie);
  return authorizeUrl(state, challenge)!;
}

github.get("/auth/github", (c) => {
  c.header("Cache-Control", "no-store");
  if (!githubAppEnabled()) return c.notFound();
  const next = isValidNext(c.req.query("next")) ? c.req.query("next")! : "/";
  if (!signInLimit.check(peerKey(c))) {
    setCookie(c, SIGNIN_ERROR_COOKIE, "Too many tries. Wait an hour and try again.", { ...sessionCookie, maxAge: 300 });
    return c.redirect(next, 302);
  }
  return c.redirect(beginSignIn(c, next, false), 302);
});

// The same start for the Mac and iOS apps, which open GitHub in the system sign-in sheet. The
// web view sets the cookies here, so the finish in the web view (in_app=1 below) finds them.
github.post("/auth/github/start", bodyLimit({ maxSize: 1_024 }), async (c) => {
  c.header("Cache-Control", "no-store");
  if (!githubAppEnabled()) return c.json({ error: "not found" }, 404);
  if (!sameOriginJson(c, "X-Slirc-Github")) return c.json({ error: "same-origin request required" }, 403);
  if (!signInLimit.check(peerKey(c))) return c.json({ error: "Too many tries. Wait an hour and try again." }, 429);
  const body = await c.req.json().catch(() => ({})) as Record<string, unknown>;
  const next = typeof body.next === "string" && isValidNext(body.next) ? body.next : "/";
  return c.json({ url: beginSignIn(c, next, body.native === true) });
});

// GitHub sends the system sign-in sheet of the Mac or iOS app here, which has none of the app's
// cookies. The state is not spent: the code and state go back to the app as slirc-auth://github,
// which only that sheet catches, and the app's web view opens this callback again with in_app=1,
// where the usual checks run with its own session and cookie. The code is useless without the
// state bound to that web view and the PKCE verifier kept here.
function handBackToApp(c: any): Response {
  const query = new URLSearchParams();
  const code = c.req.query("code") || "", state = c.req.query("state") || "", error = c.req.query("error") || "";
  if (/^[A-Za-z0-9_-]{1,200}$/.test(code)) query.set("code", code);
  query.set("state", state);
  if (/^[a-z_]{1,40}$/.test(error)) query.set("error", error);
  return new Response(null, { status: 302, headers: { Location: `slirc-auth://github?${query}`, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" } });
}

async function signInCallback(c: any, state: string): Promise<Response> {
  const nonce = getCookie(c, SIGNIN_COOKIE) || "";
  const savedNext = getCookie(c, NEXT_COOKIE);
  const next = isValidNext(savedNext) ? savedNext! : "/";
  deleteCookie(c, SIGNIN_COOKIE, { path: "/api/github" });
  deleteCookie(c, NEXT_COOKIE, { path: "/api/github" });
  const fail = (message: string) => { setCookie(c, SIGNIN_ERROR_COOKIE, message, { ...sessionCookie, maxAge: 300 }); return c.redirect(next, 302); };
  // The state works once, and only in the browser that started it.
  const verifier = nonce ? takeConnectState(state, "", nonce) : null;
  if (!verifier) return fail("That sign-in expired or was already used. Try again.");
  const code = c.req.query("code") || "";
  if (!/^[A-Za-z0-9_-]{1,200}$/.test(code)) return fail("GitHub did not confirm your account. Try again.");
  try {
    const result = await githubSignIn({ code, verifier, fetcher });
    if (!result.ok) return fail(result.reason);
    startSession(c, result.nick);
    const provisioned = await sendOnboarding(result.nick);
    return c.redirect(onboardingDestination(next, result.firstVerification, provisioned), 302);
  } catch (error) {
    console.error("GitHub sign-in failed:", error instanceof Error ? error.message : error);
    return fail("Could not sign in with GitHub. Try again, or sign in with email.");
  }
}

// Step two: GitHub sends the browser back here. Nothing happens without a state this same
// session started, and that state works once. Every outcome goes back to the Channels page,
// which reads it from /api/github/connect-result, except one: when the app is on no repository
// yet, the browser goes on to GitHub's install page. GitHub also lands here after an install,
// usually without the state, and the member then presses Connect again.
github.get("/api/github/callback", async (c) => {
  c.header("Cache-Control", "no-store");
  c.header("Referrer-Policy", "no-referrer");
  if (!githubAppEnabled()) return c.json({ error: "not found" }, 404);
  // Sign-in and connect share GitHub's one callback address; the state says which this is, and
  // whether the trip began in the Mac or iOS app.
  const trip = connectStateKind(c.req.query("state") || "");
  if (trip?.native && c.req.query("in_app") !== "1") return handBackToApp(c);
  if (trip?.kind === "signin") return signInCallback(c, c.req.query("state")!);
  const account = verifiedHuman(c);
  if (!account) return c.redirect("/", 302);
  const finish = (ok: boolean, message: string, slug?: string) => { saveResult(account.id, { ok, message, slug, badge: slug ? !!publicGroup(slug) : undefined }); return c.redirect("/channels", 302); };
  const state = c.req.query("state") || "";
  // Back from installing the app: no state to trust, so nothing is done with the code.
  if (!state) return finish(false, "If you just installed the app, press Connect a GitHub repo once more to finish.");
  const verifier = takeConnectState(state, account.id, sessionOrBearer(c)?.token ?? "");
  if (!verifier) return finish(false, "That connection expired or was already used. Start again from Connect a GitHub repo.");
  const code = c.req.query("code") || "";
  // No code means the member said no on GitHub.
  if (!/^[A-Za-z0-9_-]{1,200}$/.test(code)) return finish(false, "GitHub did not confirm your account. Try connecting again.");
  try {
    const result = await connectRepository({ code, verifier, accountId: account.id, fetcher });
    if (result.ok) return finish(true, await connectedMessage(result.slug, result.repo), result.slug);
    saveResult(account.id, { ok: false, message: result.reason, pick: result.pick });
    return c.redirect(result.install ? installUrl()! : "/channels", 302);
  } catch (error) {
    console.error("GitHub connect failed:", error instanceof Error ? error.message : error);
    return finish(false, "Could not connect the repository. Try again.");
  }
});

// A connected project either waits for an admin or, with SLIRC_GROUP_APPROVAL=auto, goes live
// now. If going live fails part way, it waits like any other and an admin can approve it.
async function connectedMessage(slug: string, repo: string): Promise<string> {
  if (groupApproval() !== "auto") return `${repo} is connected. An admin will review it, and its channels appear once it is approved.`;
  try {
    await activateGroup(slug);
    return `${repo} is live. Its channels are in your sidebar.`;
  } catch (error) {
    console.error(`going live failed for ${slug}:`, error instanceof Error ? error.message : error);
    return `${repo} is connected, but its channels could not be made yet. An admin will finish it.`;
  }
}

// Read once: the message for the member who just came back from GitHub.
github.get("/api/github/connect-result", (c) => {
  c.header("Cache-Control", "no-store");
  if (!githubAppEnabled()) return c.json({ error: "not found" }, 404);
  const account = verifiedHuman(c);
  if (!account) return c.json({ error: "verified account required" }, currentUser(c) ? 403 : 401);
  try {
    const row = db.query("DELETE FROM meta WHERE key = ? RETURNING value").get(resultKey(account.id)) as { value: string } | null;
    const result = row ? JSON.parse(row.value) : null;
    return c.json({ result: result && typeof result.message === "string" ? {
      ok: result.ok === true, message: result.message,
      ...(typeof result.slug === "string" ? { slug: result.slug, badge: result.badge === true } : {}),
      ...(Array.isArray(result.pick) ? { pick: result.pick.filter((item: unknown) => typeof item === "string") } : {}),
    } : null });
  } catch (error) {
    return appError(c, error, "Could not read the result.");
  }
});

// Picking one of several repositories, after the trip to GitHub listed them.
github.post("/api/github/connect/pick", bodyLimit({ maxSize: 1_024 }), async (c) => {
  c.header("Cache-Control", "no-store");
  if (!githubAppEnabled()) return c.json({ error: "not found" }, 404);
  const account = verifiedHuman(c);
  if (!account) return c.json({ error: "verified account required" }, currentUser(c) ? 403 : 401);
  if (!sameOriginJson(c, "X-Slirc-Groups")) return c.json({ error: "same-origin request required" }, 403);
  if (!connectLimit.check(account.id)) return c.json({ error: "Too many tries. Wait an hour and connect again." }, 429);
  const body = await c.req.json().catch(() => ({})) as Record<string, unknown>;
  if (typeof body.repo !== "string" || body.repo.length > 200) return c.json({ error: "Pick one of the repositories listed." }, 400);
  try {
    const result = await connectPicked({ accountId: account.id, repo: body.repo, fetcher });
    if (!result.ok) return c.json({ result: { ok: false, message: result.reason } });
    const message = await connectedMessage(result.slug, result.repo);
    return c.json({ result: { ok: true, message, slug: result.slug, badge: !!publicGroup(result.slug) } });
  } catch (error) {
    return appError(c, error, "Could not connect the repository.");
  }
});
