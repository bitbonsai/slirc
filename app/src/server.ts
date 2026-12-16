import { Hono, type Context } from "hono";
import { setCookie } from "hono/cookie";
import { serveStatic } from "hono/bun";
import { db } from "./db.ts";
import { assertDirectReadiness } from "./direct-readiness.ts";
import { emojiBudgetBytes, slircMode } from "./config.ts";
import { openDirectConversation } from "./direct.ts";
import { ircKey } from "./irc-key.ts";
import { accountByNick, allAccounts } from "./accounts.ts";
import { sweepExpired } from "./pairing.ts";
import { instanceHost, offeredHarnesses } from "./agent-connect.ts";
import { type Binding } from "./agent-session.ts";
import { syncAgentPresence, connectAgentTransport, resetAgentSessionState } from "./agent-session-transport.ts";
import { observeReplyLine } from "./reply-threads.ts";
import { handleRelayUpgrade, relayWebsocketHandlers, type RelaySocketData } from "./relay.ts";
import { configuredAppOrigin, isAllowedClientOrigin } from "./request-security.ts";
import { escapeHtml } from "../shared/escape-html.ts";
import { sessionByToken, currentUser, devLinks, appOrigin } from "./http/session.ts";
import { agentSessionCapabilities } from "./http/agent-support.ts";
import { cacheGravatar } from "./http/profiles.ts";
import { workspaceIconVersion } from "./http/media.ts";
import { buildClient, buildVideoEncode, versionShell, assetCacheControl } from "./http/assets.ts";
import { publicRoomPaths } from "./http/public-rooms.ts";
import { ircConnectionMeta } from "./http/irc-connection.ts";
import { pairing } from "./routes/pairing.ts";
import { safety } from "./routes/safety.ts";
import { agents } from "./routes/agents.ts";
import { admin } from "./routes/admin.ts";
import { polls } from "./routes/polls.ts";
import { channels } from "./routes/channels.ts";
import { uploads } from "./routes/uploads.ts";
import { invitations } from "./routes/invitations.ts";
import { joinlinks } from "./routes/join-links.ts";
import { bots } from "./routes/bots.ts";
import { irc } from "./routes/irc.ts";
import { embeds, PLAYER_HOSTS } from "./routes/embeds.ts";
import { peekRoutes } from "./routes/peek.ts";
import { profile } from "./routes/profile.ts";
import { auth } from "./routes/auth.ts";
import { oauth } from "./routes/oauth.ts";
import { reminders } from "./routes/reminders.ts";
import { dms } from "./routes/dms.ts";
import { welcome } from "./routes/welcome.ts";
import { push } from "./routes/push.ts";
import { projects } from "./routes/projects.ts";
import { webhooks } from "./routes/webhooks.ts";
import { groups, publicGroup } from "./routes/channel-groups.ts";
import { github } from "./routes/github.ts";
import { system } from "./routes/system.ts";
import { companionRoutes } from "./routes/companions.ts";
export { settleSignIns } from "./routes/auth.ts";
export { clientVersion, buildClient, assetVersion, versionShell } from "./http/assets.ts";
export { untrustedMediaHeaders } from "./http/media.ts";
export { agentSessionCapabilities, AGENT_POLL_MAX_WAIT_S, AGENT_SSE_KEEPALIVE_MS } from "./http/agent-support.ts";
export { sessionByToken } from "./http/session.ts";

assertDirectReadiness(db);

const app = new Hono();

// /auth/logout, and /irc. Only allowed origins get reflected, and

const multiInstanceCors = async (c: any, next: () => Promise<void>) => {
  const origin = c.req.header("Origin");
  const isDevCors = devLinks || process.env.NODE_ENV === "development" || process.env.SLIRC_DEV_PROFILE === "slirc2";
  const allowed = !!origin && isAllowedClientOrigin(origin, { dev: isDevCors });
  if (c.req.method === "OPTIONS") {
    if (allowed) {
      c.header("Access-Control-Allow-Origin", origin);
      c.header("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
      c.header("Access-Control-Allow-Headers", "Authorization, Content-Type");
      c.header("Access-Control-Allow-Credentials", "false");
      c.header("Access-Control-Max-Age", "600");
      c.header("Vary", "Origin");
    }
    return c.body(null, 204);
  }
  await next();
  if (!allowed) return;
  const headers = new Headers(c.res.headers);
  headers.set("Access-Control-Allow-Origin", origin);
  headers.set("Access-Control-Allow-Headers", "Authorization, Content-Type");
  headers.set("Access-Control-Allow-Credentials", "false");
  const vary = headers.get("Vary");
  if (!vary) headers.set("Vary", "Origin");
  else if (!vary.split(",").some((part) => part.trim().toLowerCase() === "origin")) headers.set("Vary", `${vary}, Origin`);
  c.res = new Response(c.res.body, { status: c.res.status, statusText: c.res.statusText, headers });
};
app.use("/auth/me", multiInstanceCors);
app.use("/auth/logout", multiInstanceCors);
app.use("/irc", multiInstanceCors);

app.use("*", async (c, next) => {
  if (devLinks && c.req.method === "GET") {
    c.header("Cache-Control", "no-store");

    const phone = c.req.query("phone");
    if (phone !== undefined) setCookie(c, "slirc_phone", phone === "1" ? "1" : "", { path: "/", sameSite: "Lax" });
  }
  await next();
});

app.use("*", async (c, next) => {
  await next();
  const isShell = c.req.path === "/sw.js" || (c.res.headers.get("content-type") || "").includes("text/html");
  if (!isShell || c.res.headers.has("Cache-Control")) return;
  const headers = new Headers(c.res.headers);
  headers.set("Cache-Control", "no-cache");
  c.res = new Response(c.res.body, { status: c.res.status, statusText: c.res.statusText, headers });
});

export function contentSecurityPolicy(): string {
  return [
    "default-src 'self'",
    "script-src 'self' 'unsafe-eval'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https:",
    `frame-src ${[...PLAYER_HOSTS].map((host) => `https://${host}`).join(" ")}`,
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");
}
app.use("*", async (c, next) => {
  await next();
  if (!(c.res.headers.get("content-type") || "").includes("text/html") || c.res.headers.has("Content-Security-Policy")) return;
  const headers = new Headers(c.res.headers);
  headers.set("Content-Security-Policy", contentSecurityPolicy());
  c.res = new Response(c.res.body, { status: c.res.status, statusText: c.res.statusText, headers });
});

app.use("*", async (c, next) => {
  await next();
  const path = c.req.path;
  if (c.req.method !== "GET" || path.startsWith("/api/") || path === "/sw.js" || c.res.status !== 200) return;
  if (!/\.(js|css|webmanifest|svg)$/.test(path) || c.res.headers.has("Cache-Control")) return;
  const headers = new Headers(c.res.headers);
  headers.set("Cache-Control", await assetCacheControl(path, c.req.query("v")));
  c.res = new Response(c.res.body, { status: c.res.status, statusText: c.res.statusText, headers });
});

app.route("/", system);
app.route("/", pairing);
app.route("/", agents);
app.route("/", bots);
app.route("/", irc);
app.route("/", profile);
app.route("/", admin);
app.route("/", reminders);
app.route("/", polls);
app.route("/", dms);
app.route("/", safety);
app.route("/", auth);
app.route("/", oauth);
app.route("/", invitations);
app.route("/", welcome);
app.route("/", peekRoutes);
app.route("/", push);
app.route("/", embeds);
app.route("/", uploads);
app.route("/", channels);
app.route("/", projects);
app.route("/", webhooks);
app.route("/", groups);
app.route("/", github);
app.route("/", joinlinks);
app.route("/", companionRoutes);

for (const account of allAccounts()) void cacheGravatar(account.nick);

async function ensureDirectConversation(nick: string, other: string): Promise<void> {
  try {
    await openDirectConversation(nick, other);
  } catch (error) {
    console.error(`direct channel failed for ${nick} and ${other}:`, error);
  }
}

emojiBudgetBytes();

function injectCandidateHead(html: string): string {
  const head: string[] = [];
  if (!/rel="manifest"/.test(html)) head.push('<link rel="manifest" href="/manifest.webmanifest" />');
  if (!html.includes("sw-register.js")) head.push('<script src="/sw-register.js"></script>');
  return head.length ? html.replace("</head>", `${head.join("")}</head>`) : html;
}

// /api/workspace-icon only when there is one: a missing icon is a 404 the console reports.
function injectWorkspaceIcon(html: string): string {
  const version = workspaceIconVersion();
  return version ? html.replace("</head>", `<meta name="slirc-workspace-icon" content="${version}" /></head>`) : html;
}
async function clientShell(c: Context) {
  const html = await Bun.file("./public/index.html").text();
  c.header("Cache-Control", "no-cache");
  return c.html(await versionShell(injectWorkspaceIcon(injectCandidateHead(html))));
}
const serveShell = clientShell;

async function clientBundle(c: Context) {
  const build = await buildClient();
  if (!build) return c.text("Client build failed. Check app log.", 503);
  c.header("Cache-Control", await assetCacheControl("/client.js", c.req.query("v")));
  return c.body(build.body, 200, { "Content-Type": "text/javascript; charset=utf-8" });
}

for (const tab of ["/", "/dms", "/more"]) {
  app.get(tab, clientShell);
}
for (const pub of publicRoomPaths()) app.get(`/${pub}`, serveShell);

for (const doc of ["", "about", "agents", "bots", "channels", "clients", "comparison", "getting-started", "messages", "notifications", "privacy", "threads"]) {
  const path = doc ? `/docs/${doc}` : "/docs";
  const file = doc ? `/docs/${doc}/index.html` : "/docs/index.html";
  app.get(path, serveStatic({ root: "./public", rewriteRequestPath: () => file }));
  app.get(`${path}/`, serveStatic({ root: "./public", rewriteRequestPath: () => file }));
}

app.get("/welcome", async (c) => {
  const irc = ircConnectionMeta();

  const today = offeredHarnesses().map((harness) => harness.name);
  const named = today.length < 2 ? today.join("") : `${today.slice(0, -1).join(", ")} and ${today.at(-1)}`;
  const agentsToday = today.length ? `${named} ${today.length > 1 ? "work" : "works"} today.` : "";
  const fill: Record<string, string> = { host: instanceHost(), ircHost: irc.host, ircPort: String(irc.port), agentsToday };
  let html = await Bun.file("./public/welcome.html").text();

  if (!irc.host || irc.local) html = html.replace(/<li data-irc>[\s\S]*?<\/li>/, "");

  if (!agentSessionCapabilities.enabled || !today.length) html = html.replace(/<li data-agents>[\s\S]*?<\/li>/, "");
  html = html.replace(/\{\{(host|ircHost|ircPort|agentsToday)\}\}/g, (_, key: string) => escapeHtml(fill[key]));
  c.header("Cache-Control", "no-cache");
  return c.html(await versionShell(html));
});

const APPLE_APPLINK_COMPONENTS = ["/", "/dm/*", "/pair", "/pair/*", "/j/*", "/join/*", "/auth/verify", "/admission"].map((path) => ({ "/": path }));

export function appleAppIds(raw = process.env.APPLE_APP_IDS): string[] {
  return (raw || "").split(",").map((id) => id.trim()).filter(Boolean);
}

app.get("/.well-known/apple-app-site-association", (c) => {
  const appIDs = appleAppIds();
  if (!appIDs.length) return c.notFound();
  c.header("Cache-Control", "public, max-age=3600");
  return c.json({ applinks: { details: [{ appIDs, components: APPLE_APPLINK_COMPONENTS }] } });
});

export function androidAssetLinks(env: NodeJS.ProcessEnv = process.env): Array<{
  relation: string[];
  target: { namespace: "android_app"; package_name: string; sha256_cert_fingerprints: string[] };
}> {
  const byPackage = new Map<string, Set<string>>();
  const add = (pkg: string, fp: string) => {
    const p = pkg.trim();
    const f = fp.trim().toUpperCase();
    if (!p || !/^[0-9A-F]{2}(:[0-9A-F]{2}){31}$/.test(f)) return;
    let set = byPackage.get(p);
    if (!set) { set = new Set(); byPackage.set(p, set); }
    set.add(f);
  };
  for (const entry of (env.ANDROID_APP_LINKS || "").split(",")) {
    const idx = entry.indexOf(":");
    if (idx > 0) add(entry.slice(0, idx), entry.slice(idx + 1));
  }
  const pkg = (env.ANDROID_PACKAGE_NAME || "").trim();
  if (pkg) {
    for (const fp of (env.ANDROID_SHA256_FINGERPRINTS || "").split(",")) add(pkg, fp);
  }
  return [...byPackage.entries()].map(([package_name, fps]) => ({
    relation: ["delegate_permission/common.handle_all_urls"],
    target: { namespace: "android_app", package_name, sha256_cert_fingerprints: [...fps] },
  }));
}

app.get("/.well-known/assetlinks.json", (c) => {
  const links = androidAssetLinks();
  if (!links.length) return c.notFound();
  c.header("Cache-Control", "public, max-age=3600");
  return c.json(links);
});

app.get("/llms.txt", (c) => c.redirect("/docs/llms.txt", 302));
app.get("/join/:token", serveShell);

app.get("/g/:slug", (c) => {
  const slug = c.req.param("slug").toLowerCase();
  return publicGroup(slug) ? c.redirect(`/#${slug}-general`, 302) : c.notFound();
});
app.get("/admission", serveShell);
// /new is where a maintainer starts a project: the Channels page, with Connect a GitHub repo.
for (const route of ["/profile", "/preferences", "/settings", "/channels", "/new", "/invitations", "/prelaunch", "/clients", "/agents", "/admin"]) app.get(route, clientShell);

app.get("/dm/:nick", async (c) => {
  const nick = currentUser(c);
  if (nick && nick.toLowerCase() === c.req.param("nick").toLowerCase()) return c.redirect("/profile", 302);
  return serveShell(c);
});

app.get("/pair", serveShell);

app.get("/pair/:code", (c) => c.redirect(`/?pair=${encodeURIComponent(c.req.param("code"))}`, 302));

app.get("/client.js", clientBundle);
app.get("/video-encode.js", async (c) => {
  const build = await buildVideoEncode();
  if (!build) return c.text("Video encoder build failed. Check app log.", 503);
  c.header("Cache-Control", await assetCacheControl("/video-encode.js", c.req.query("v")));
  return c.body(build.body, 200, { "Content-Type": "text/javascript; charset=utf-8" });
});

app.get("/index.html", clientShell);

app.get("/boot.html", (c) => c.redirect("/", 302));
app.get("/sw.js", async (c) => c.body(await Bun.file("./public/sw.js").text(), 200, { "Content-Type": "text/javascript; charset=utf-8" }));

app.get("/style.css", async (c, next) => {
  const forced = devLinks && (c.req.header("Cookie") || "").includes("slirc_phone=1");
  if (!forced) return next();
  const css = await Bun.file("./public/style.css").text();
  const phone = css.replaceAll("(not (pointer: coarse))", "(not (min-width: 0))")
    .replaceAll("(pointer: coarse)", "(pointer: coarse), (min-width: 0)");
  c.header("Cache-Control", "no-store");
  return c.body(phone, 200, { "Content-Type": "text/css; charset=utf-8" });
});

app.get("*", serveStatic({ root: "./public" }));

export { app };

const port = Number(process.env.PORT || 8080);

// /irc is the authenticated IRC relay (relay.ts), mounted on the app's own origin in every

const baseRelayDeps = {
  sessionByToken,
  ircPasswordFor: (nick: string) => accountByNick(nick)?.ircPassword,
  appOrigin: process.env.NODE_ENV === "test" && !process.env.APP_ORIGIN && !process.env.APP_HOST ? "" : configuredAppOrigin(),
  isAllowedClientOrigin: (origin: string | null | undefined) =>
    isAllowedClientOrigin(origin, { dev: devLinks || process.env.NODE_ENV === "development" || process.env.SLIRC_DEV_PROFILE === "slirc2" }),
  ergoHost: process.env.ERGO_HOST || "ergo",
  ergoPort: Number(process.env.ERGO_PORT || 6667),
  webircPass: process.env.ERGO_WEBIRC_PASS,
  mode: slircMode(),
  onLine: observeReplyLine,
};
const relayHandlers = relayWebsocketHandlers(baseRelayDeps);
if (process.env.NODE_ENV !== "test") {

  resetAgentSessionState();
  for (const binding of db.query("SELECT * FROM agent_session_bindings WHERE status='ready'").all() as Binding[]) {
    void connectAgentTransport(binding).catch(() => console.error(`session transport unavailable for ${binding.id}`));
  }
}

ircKey();
const server = process.env.NODE_ENV === "test" ? null : Bun.serve<RelaySocketData>({
  port,
  idleTimeout: 255,
  fetch(req, server) {
    const url = new URL(req.url);
    if (url.pathname === "/irc") {
      return handleRelayUpgrade(
        req,
        "/irc",
        (r, options) => server.upgrade(r, options),
        { ...baseRelayDeps, appOrigin: appOrigin(req.headers.get("Host")) },
        server.requestIP(req)?.address || "127.0.0.1",
      );
    }
    return app.fetch(req, { server });
  },
  websocket: {
    open(ws) { relayHandlers.open(ws as any); },
    message(ws, raw) { relayHandlers.message(ws as any, raw); },
    close(ws) { relayHandlers.close(ws as any); },
  },
});
if (server) {
  const sweepTimer = setInterval(sweepExpired, 60_000);
  sweepTimer.unref();
  const agentPresenceTimer = setInterval(syncAgentPresence, 5_000);
  agentPresenceTimer.unref();
  const shutdown = async () => {
    await server.stop(true);
    process.exit(0);
  };
  process.once("SIGTERM", shutdown);
  process.once("SIGINT", shutdown);
  console.log(`app listening on :${port}`);
}
