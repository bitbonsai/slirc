import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { sameOriginJson, sessionOrBearer, verifiedHuman, currentUser } from "../http/session.ts";
import { appError } from "../http/common.ts";
import { createLimiter } from "../request-security.ts";
import { db } from "../db.ts";
import { authorizeUrl, githubAppEnabled, installUrl, type GithubFetch } from "../github-app.ts";
import { activateGroup, publicGroup } from "./channel-groups.ts";
import { connectPicked, connectRepository, newConnectState, takeConnectState, type PickItem } from "../github-connect.ts";

export const github = new Hono();

// Connecting a GitHub repository (github-connect.ts). Every route is not found while the GitHub
// App is not configured, so an instance without one shows and answers nothing new.
const connectLimit = createLimiter({ limit: 10, windowMs: 60 * 60_000 });

// Tests answer GitHub's side here; production uses the real fetch.
let fetcher: GithubFetch | undefined;
export function setGithubFetch(next: GithubFetch | undefined): void { fetcher = next; }

// The outcome of the last trip to GitHub, kept for the member until their page reads it once.
const resultKey = (accountId: string) => `github-connect:${accountId}`;
type Result = { ok: boolean; message: string; slug?: string; repo?: string; live?: boolean; badge?: boolean; pick?: PickItem[]; install?: string } | { pending: true; at: number };
function saveResult(accountId: string, result: Result): void {
  db.query("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(resultKey(accountId), JSON.stringify(result));
}

// Step one: a state bound to this session, and GitHub's authorize page to take it to.
github.post("/api/github/connect", bodyLimit({ maxSize: 1_024 }), (c) => {
  c.header("Cache-Control", "no-store");
  if (!githubAppEnabled()) return c.json({ error: "not found" }, 404);
  const account = verifiedHuman(c);
  if (!account) return c.json({ error: "verified account required" }, currentUser(c) ? 403 : 401);
  if (!sameOriginJson(c, "X-Slirc-Groups")) return c.json({ error: "same-origin request required" }, 403);
  if (!connectLimit.check(account.id)) return c.json({ error: "Too many tries. Wait an hour and connect again." }, 429);
  const { state } = newConnectState(account.id, sessionOrBearer(c)?.token ?? "");
  return c.json({ url: authorizeUrl(state) });
});

// The work after GitHub sends the browser back runs after the redirect, so the Channels page can
// say it is loading. The user token lives only in this promise. Tests wait on it with settleConnects().
const connectsInFlight = new Set<Promise<unknown>>();
export async function settleConnects(): Promise<void> {
  while (connectsInFlight.size) await Promise.all([...connectsInFlight]);
}

// Step two: GitHub sends the browser back here. Nothing happens without a state this same
// session started, and that state works once. Every outcome goes back to the Channels page,
// which reads it from /api/github/connect-result: at once for a refusal here, and for the work
// with GitHub once it is done. When the app is on no repository yet, the result carries GitHub's
// install page. GitHub also lands here after an install, usually without the state, and the
// member then presses Connect again.
github.get("/api/github/callback", async (c) => {
  c.header("Cache-Control", "no-store");
  c.header("Referrer-Policy", "no-referrer");
  if (!githubAppEnabled()) return c.json({ error: "not found" }, 404);
  const account = verifiedHuman(c);
  if (!account) return c.redirect("/", 302);
  const finish = (ok: boolean, message: string, slug?: string) => { saveResult(account.id, { ok, message, slug, badge: slug ? !!publicGroup(slug) : undefined }); return c.redirect("/channels", 302); };
  const state = c.req.query("state") || "";
  // Back from installing the app: no state to trust, so nothing is done with the code.
  if (!state) return finish(false, "If you just installed the app, press Connect a GitHub repo once more to finish.");
  if (!takeConnectState(state, account.id, sessionOrBearer(c)?.token ?? "")) return finish(false, "That connection expired or was already used. Start again from Connect a GitHub repo.");
  const code = c.req.query("code") || "";
  // No code means the member said no on GitHub.
  if (!/^[A-Za-z0-9_-]{1,200}$/.test(code)) return finish(false, "GitHub did not confirm your account. Try connecting again.");
  saveResult(account.id, { pending: true, at: Date.now() });
  const work = (async () => {
    try {
      const result = await connectRepository({ code, accountId: account.id, fetcher });
      if (result.ok) {
        saveResult(account.id, { ok: true, ...await connectedMessage(result.slug, result.repo), slug: result.slug, repo: result.repo, badge: !!publicGroup(result.slug) });
      } else {
        saveResult(account.id, { ok: false, message: result.reason, pick: result.pick, install: result.install ? installUrl()! : undefined });
      }
    } catch (error) {
      console.error("GitHub connect failed:", error instanceof Error ? error.message : error);
      saveResult(account.id, { ok: false, message: "Could not connect the repository. Try again." });
    }
  })().finally(() => connectsInFlight.delete(work));
  connectsInFlight.add(work);
  return c.redirect("/channels", 302);
});

// A result still being worked on for longer than this is treated as lost, as after a restart.
const PENDING_MS = 2 * 60_000;

// A connected project goes live at once. If that fails part way, it stays as it is, not live,
// and an admin can delete it.
async function connectedMessage(slug: string, repo: string): Promise<{ message: string; live: boolean }> {
  try {
    await activateGroup(slug);
    return { message: `${repo} is live. Its channels are in your sidebar.`, live: true };
  } catch (error) {
    console.error(`going live failed for ${slug}:`, error instanceof Error ? error.message : error);
    return { message: `${repo} is connected, but its channels could not be made. Ask an admin to delete it and connect again.`, live: false };
  }
}

// Read once: the message for the member who just came back from GitHub.
github.get("/api/github/connect-result", (c) => {
  c.header("Cache-Control", "no-store");
  if (!githubAppEnabled()) return c.json({ error: "not found" }, 404);
  const account = verifiedHuman(c);
  if (!account) return c.json({ error: "verified account required" }, currentUser(c) ? 403 : 401);
  try {
    const kept = db.query("SELECT value FROM meta WHERE key = ?").get(resultKey(account.id)) as { value: string } | null;
    const peek = kept ? JSON.parse(kept.value) : null;
    // Still talking to GitHub: the page shows it is loading and asks again.
    if (peek?.pending === true && Date.now() - Number(peek.at) < PENDING_MS) return c.json({ result: null, pending: true });
    const row = db.query("DELETE FROM meta WHERE key = ? RETURNING value").get(resultKey(account.id)) as { value: string } | null;
    const result = row ? JSON.parse(row.value) : null;
    if (result?.pending === true) return c.json({ result: { ok: false, message: "Connecting took too long. Press Connect a GitHub repo again." } });
    return c.json({ result: result && typeof result.message === "string" ? {
      ok: result.ok === true, message: result.message,
      ...(typeof result.slug === "string" ? { slug: result.slug, repo: typeof result.repo === "string" ? result.repo : result.slug, live: result.live === true, badge: result.badge === true } : {}),
      ...(Array.isArray(result.pick) ? { pick: result.pick.filter((item: any) => typeof item?.fullName === "string" && typeof item?.name === "string") } : {}),
      ...(typeof result.install === "string" && result.install.startsWith("https://github.com/") ? { install: result.install } : {}),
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
    return c.json({ result: { ok: true, ...await connectedMessage(result.slug, result.repo), slug: result.slug, repo: result.repo, badge: !!publicGroup(result.slug) } });
  } catch (error) {
    return appError(c, error, "Could not connect the repository.");
  }
});
