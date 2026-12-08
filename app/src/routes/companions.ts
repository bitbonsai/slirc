import { Hono } from "hono";
import { createLimiter } from "../request-security.ts";
import { currentUser, verifiedHuman, sameOriginJson } from "../http/session.ts";
import { fetchPublic } from "../safe-fetch.ts";
import { memberChannels } from "../rooms.ts";
import { companionBySlug, companionReplyText, instanceCompanions, mintHandoffToken, saveCompanions, signCompanionCommand } from "../companions.ts";
import { companionUrl, type CompanionLink } from "../../shared/companions.ts";
import { type Account } from "../accounts.ts";

// Companion apps: the admin's list, one forwarded slash command, and the short-lived handoff
// token. Every route here is members-only; only the PUT changes anything.
export const companionRoutes = new Hono();

const COMMAND_MAX_CHARS = 1_000;
const REPLY_MAX_BYTES = 4_000;

const handoffLimit = createLimiter({ limit: 60, windowMs: 60_000 });
const commandLimit = createLimiter({ limit: 30, windowMs: 60_000 });

const viewer = (c: any) => {
  c.header("Cache-Control", "private, no-store");
  const account = verifiedHuman(c);
  if (!account) return { response: c.json({ error: "members only" }, currentUser(c) ? 403 : 401) };
  return { account };
};

// The list as every member sees it: these are links, so every field is public.
companionRoutes.get("/api/companions", (c) => {
  const who = viewer(c);
  if ("response" in who) return who.response;
  return c.json({ companions: instanceCompanions() });
});

companionRoutes.put("/api/admin/companions", async (c) => {
  c.header("Cache-Control", "no-store");
  const admin = verifiedHuman(c);
  if (!admin) return c.json({ error: "not signed in" }, currentUser(c) ? 403 : 401);
  if (admin.role !== "admin") return c.json({ error: "admin required" }, 403);
  if (!sameOriginJson(c, "X-Slirc-Admin")) return c.json({ error: "cross-site request refused" }, 403);
  const result = saveCompanions(await c.req.json().catch(() => null));
  if ("error" in result) return c.json(result, 400);
  return c.json(result);
});

// One slash command, forwarded. The address is the companion's own template, so the request can
// only ever go where an admin pointed it; the guarded fetch keeps it off private networks and
// caps the size, redirects and time. Companions sign the same price of trust as a link preview.
companionRoutes.post("/api/companions/:slug/command", async (c) => {
  const who = viewer(c);
  if ("response" in who) return who.response;
  if (!sameOriginJson(c, "X-Slirc-Companion")) return c.json({ error: "cross-site request refused" }, 403);
  if (!commandLimit.check(who.account.id)) return c.json({ error: "Too many companion commands. Try again in a minute." }, 429);
  const companion = companionBySlug(c.req.param("slug"));
  if (!companion) return c.json({ error: "not found" }, 404);
  const body = (await c.req.json().catch(() => null)) as { room?: unknown; args?: unknown } | null;
  const room = typeof body?.room === "string" ? body.room.slice(0, 120) : "";
  const args = typeof body?.args === "string" ? body.args.slice(0, COMMAND_MAX_CHARS) : "";
  const url = companionUrl(companion, { room, args });
  let target: URL;
  try { target = new URL(url); } catch { return c.json({ error: "That companion has no forwardable address." }, 400); }
  if (target.protocol !== "https:") return c.json({ error: "That companion has no forwardable address." }, 400);
  const { ts, sig } = signCompanionCommand(companion.slug, args);
  target.searchParams.set("slirc_ts", String(ts));
  target.searchParams.set("slirc_sig", sig);
  let page;
  try {
    page = await fetchPublic(target, {
      accept: "text/plain, application/json",
      // A companion answer is one short line; no redirect means no second, unchecked address.
      maxHops: 0,
      allowPrivate: process.env.EMBED_ALLOW_PRIVATE === "true",
      timeoutMs: 6_000,
      userAgent: "Slirc companion",
    });
  } catch { return c.json({ error: "Could not reach that companion." }, 502); }
  let text = "";
  try { if (page.ok) text = companionReplyText(await page.text(REPLY_MAX_BYTES)); }
  finally { page.close(); }
  return c.json({ text, url, status: page.status });
});

// A 60-second statement of who the member is, signed with a key derived from the instance's IRC
// key. The companion verifies it with the same derivation and never sees the key itself.
companionRoutes.post("/api/companions/:slug/handoff", (c) => {
  const who = viewer(c);
  if ("response" in who) return who.response;
  if (!sameOriginJson(c, "X-Slirc-Companion")) return c.json({ error: "cross-site request refused" }, 403);
  if (!handoffLimit.check(who.account.id)) return c.json({ error: "Too many handoffs. Try again in a minute." }, 429);
  const companion = companionBySlug(c.req.param("slug"));
  if (!companion) return c.json({ error: "not found" }, 404);
  const { token, exp, url } = mintHandoff(who.account, companion);
  return c.json({ token, aud: companion.slug, exp, url });
});

// The same handoff as a page: a link in the sidebar points here, so one click both signs the member
// in and opens the companion. The token is spent by the companion at once and never lingers in a
// bookmark, because the address the browser ends on is the companion's own.
companionRoutes.get("/companions/:slug/handoff", (c) => {
  const who = viewer(c);
  if ("response" in who) return who.response;
  if (!handoffLimit.check(who.account.id)) return c.json({ error: "Too many handoffs. Try again in a minute." }, 429);
  const companion = companionBySlug(c.req.param("slug"));
  if (!companion) return c.json({ error: "not found" }, 404);
  const { url } = mintHandoff(who.account, companion);
  return c.redirect(url);
});

// Who the member is, for 60 seconds, for one companion. Claims never carry anything the companion
// could not already see in Slirc: the account id, the nick, the role and the channels they read.
function mintHandoff(account: Account, companion: CompanionLink) {
  const { token, exp } = mintHandoffToken({
    sub: account.id,
    nick: account.nick,
    role: account.role,
    channels: memberChannels(account.nick),
    aud: companion.slug,
  });
  let url = companionUrl(companion, {});
  try {
    const base = url.startsWith("/") ? process.env.APP_ORIGIN : undefined;
    const target = base ? new URL(url, base) : new URL(url);
    target.searchParams.set("slirc_handoff", token);
    url = target.href;
  } catch { /* a helper page with no address still gets the token itself */ }
  return { token, exp, url };
}
