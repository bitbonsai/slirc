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

const connectLimit = createLimiter({ limit: 10, windowMs: 60 * 60_000 });

let fetcher: GithubFetch | undefined;
export function setGithubFetch(next: GithubFetch | undefined): void { fetcher = next; }

const resultKey = (accountId: string) => `github-connect:${accountId}`;
type Result = { ok: boolean; message: string; slug?: string; repo?: string; live?: boolean; badge?: boolean; pick?: PickItem[]; install?: string } | { pending: true; at: number };
function saveResult(accountId: string, result: Result): void {
  db.query("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(resultKey(accountId), JSON.stringify(result));
}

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

const connectsInFlight = new Set<Promise<unknown>>();
export async function settleConnects(): Promise<void> {
  while (connectsInFlight.size) await Promise.all([...connectsInFlight]);
}

github.get("/api/github/callback", async (c) => {
  c.header("Cache-Control", "no-store");
  c.header("Referrer-Policy", "no-referrer");
  if (!githubAppEnabled()) return c.json({ error: "not found" }, 404);
  const account = verifiedHuman(c);
  if (!account) return c.redirect("/", 302);
  const finish = (ok: boolean, message: string, slug?: string) => { saveResult(account.id, { ok, message, slug, badge: slug ? !!publicGroup(slug) : undefined }); return c.redirect("/channels", 302); };
  const state = c.req.query("state") || "";

  if (!state) return finish(false, "If you just installed the app, press Connect a GitHub repo once more to finish.");
  if (!takeConnectState(state, account.id, sessionOrBearer(c)?.token ?? "")) return finish(false, "That connection expired or was already used. Start again from Connect a GitHub repo.");
  const code = c.req.query("code") || "";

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

const PENDING_MS = 2 * 60_000;

async function connectedMessage(slug: string, repo: string): Promise<{ message: string; live: boolean }> {
  try {
    await activateGroup(slug);
    return { message: `${repo} is live. Its channels are in your sidebar.`, live: true };
  } catch (error) {
    console.error(`going live failed for ${slug}:`, error instanceof Error ? error.message : error);
    return { message: `${repo} is connected, but its channels could not be made. Ask an admin to delete it and connect again.`, live: false };
  }
}

github.get("/api/github/connect-result", (c) => {
  c.header("Cache-Control", "no-store");
  if (!githubAppEnabled()) return c.json({ error: "not found" }, 404);
  const account = verifiedHuman(c);
  if (!account) return c.json({ error: "verified account required" }, currentUser(c) ? 403 : 401);
  try {
    const kept = db.query("SELECT value FROM meta WHERE key = ?").get(resultKey(account.id)) as { value: string } | null;
    const peek = kept ? JSON.parse(kept.value) : null;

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
