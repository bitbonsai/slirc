import { Hono } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { accountByEmail, provisionAccount, validEmail } from "../accounts.ts";
import { slircMode } from "../config.ts";
import { db } from "../db.ts";
import { sendOnboarding } from "../http/onboarding.ts";
import { completeFirstVerification, devLinks, startSession } from "../http/session.ts";
import { onboardingDestination } from "../onboarding.ts";
import { isValidNext } from "../rooms.ts";

export type OAuthProvider = "github" | "google";

const STATE_COOKIE = "slirc_oauth_state";
const STATE_TTL_S = 600;

function providerConfig(provider: OAuthProvider): { clientId: string; clientSecret: string } | null {
  if (provider === "github") {
    const clientId = (process.env.SLIRC_GITHUB_OAUTH_CLIENT_ID || process.env.GITHUB_APP_CLIENT_ID || "").trim();
    const clientSecret = (process.env.SLIRC_GITHUB_OAUTH_CLIENT_SECRET || process.env.GITHUB_APP_CLIENT_SECRET || "").trim();
    return clientId && clientSecret ? { clientId, clientSecret } : null;
  }
  const clientId = (process.env.SLIRC_GOOGLE_OAUTH_CLIENT_ID || "").trim();
  const clientSecret = (process.env.SLIRC_GOOGLE_OAUTH_CLIENT_SECRET || "").trim();
  return clientId && clientSecret ? { clientId, clientSecret } : null;
}

export function oauthProviders(): { github: boolean; google: boolean } {
  return {
    github: !!providerConfig("github"),
    google: !!providerConfig("google"),
  };
}

function originFromRequest(url: string, host?: string): string {
  const configured = (process.env.APP_ORIGIN || process.env.SLIRC_ORIGIN || "").trim().replace(/\/+$/, "");
  if (configured && /^https?:\/\//i.test(configured)) return configured;
  const parsed = new URL(url);
  if (host && /^[a-z0-9.-]+(:\d+)?$/i.test(host)) return `${parsed.protocol}//${host}`;
  return parsed.origin;
}

function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

async function fetchGitHubIdentity(code: string, redirectUri: string, cfg: { clientId: string; clientSecret: string }): Promise<{ email: string; nick: string } | null> {
  const tokenRes = await fetch("https://github.com/login/oauth/access_token", {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/json" },
    body: JSON.stringify({ client_id: cfg.clientId, client_secret: cfg.clientSecret, code, redirect_uri: redirectUri }),
  });
  if (!tokenRes.ok) return null;
  const tokenBody = (await tokenRes.json().catch(() => ({}))) as { access_token?: unknown };
  const accessToken = typeof tokenBody.access_token === "string" ? tokenBody.access_token : "";
  if (!accessToken) return null;

  const headers = { Authorization: `Bearer ${accessToken}`, Accept: "application/vnd.github+json", "User-Agent": "Slirc" };
  const [userRes, emailsRes] = await Promise.all([
    fetch("https://api.github.com/user", { headers }),
    fetch("https://api.github.com/user/emails", { headers }),
  ]);
  if (!userRes.ok || !emailsRes.ok) return null;
  const user = (await userRes.json().catch(() => ({}))) as { login?: unknown; name?: unknown };
  const emails = (await emailsRes.json().catch(() => [])) as { email?: unknown; primary?: unknown; verified?: unknown }[];
  const picked = (Array.isArray(emails) ? emails : []).find((item) => item?.verified === true && item?.primary === true && typeof item.email === "string")
    ?? (Array.isArray(emails) ? emails : []).find((item) => item?.verified === true && typeof item.email === "string");
  const email = typeof picked?.email === "string" ? picked.email.trim().toLowerCase() : "";
  if (!validEmail(email)) return null;
  const nick = (typeof user.login === "string" && user.login.trim()) || (typeof user.name === "string" && user.name.trim()) || email.split("@", 1)[0] || "member";
  return { email, nick: nick.slice(0, 80) };
}

async function fetchGoogleIdentity(code: string, redirectUri: string, cfg: { clientId: string; clientSecret: string }): Promise<{ email: string; nick: string } | null> {
  const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: cfg.clientId,
      client_secret: cfg.clientSecret,
      code,
      redirect_uri: redirectUri,
      grant_type: "authorization_code",
    }),
  });
  if (!tokenRes.ok) return null;
  const tokenBody = (await tokenRes.json().catch(() => ({}))) as { access_token?: unknown };
  const accessToken = typeof tokenBody.access_token === "string" ? tokenBody.access_token : "";
  if (!accessToken) return null;

  const userRes = await fetch("https://openidconnect.googleapis.com/v1/userinfo", {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!userRes.ok) return null;
  const user = (await userRes.json().catch(() => ({}))) as { email?: unknown; email_verified?: unknown; given_name?: unknown; name?: unknown };
  const email = user.email_verified === true && typeof user.email === "string" ? user.email.trim().toLowerCase() : "";
  if (!validEmail(email)) return null;
  const nick = (typeof user.given_name === "string" && user.given_name.trim())
    || (typeof user.name === "string" && user.name.trim())
    || email.split("@", 1)[0]
    || "member";
  return { email, nick: nick.slice(0, 80) };
}

export const oauth = new Hono();

oauth.get("/auth/oauth/:provider", (c) => {
  const provider = c.req.param("provider");
  if (provider !== "github" && provider !== "google") return c.text("Unknown provider", 404);
  const cfg = providerConfig(provider);
  if (!cfg) return c.redirect("/?login=invalid", 302);
  const requestedNext = c.req.query("next");
  const next = isValidNext(requestedNext) && requestedNext ? requestedNext : "/";
  const state = randomBytes(24).toString("base64url");
  const origin = originFromRequest(c.req.url, c.req.header("Host"));
  const redirectUri = `${origin}/auth/oauth/${provider}/callback`;
  const secure = origin.startsWith("https://");
  setCookie(c, STATE_COOKIE, JSON.stringify({ state, provider, next }), {
    httpOnly: true,
    sameSite: "Lax",
    secure,
    path: "/auth/oauth",
    maxAge: STATE_TTL_S,
  });
  if (provider === "github") {
    const url = new URL("https://github.com/login/oauth/authorize");
    url.searchParams.set("client_id", cfg.clientId);
    url.searchParams.set("redirect_uri", redirectUri);
    url.searchParams.set("scope", "read:user user:email");
    url.searchParams.set("state", state);
    return c.redirect(url.toString(), 302);
  }
  const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  url.searchParams.set("client_id", cfg.clientId);
  url.searchParams.set("redirect_uri", redirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", "openid email profile");
  url.searchParams.set("state", state);
  return c.redirect(url.toString(), 302);
});

oauth.get("/auth/oauth/:provider/callback", async (c) => {
  const provider = c.req.param("provider");
  if (provider !== "github" && provider !== "google") return c.text("Unknown provider", 404);
  const cfg = providerConfig(provider);
  const rawCookie = getCookie(c, STATE_COOKIE);
  deleteCookie(c, STATE_COOKIE, { path: "/auth/oauth" });
  if (!cfg || !rawCookie) return c.redirect("/?login=invalid", 302);

  let saved: { state?: unknown; provider?: unknown; next?: unknown };
  try { saved = JSON.parse(rawCookie); } catch { return c.redirect("/?login=invalid", 302); }
  const code = c.req.query("code") || "";
  const state = c.req.query("state") || "";
  const next = typeof saved.next === "string" && isValidNext(saved.next) ? saved.next : "/";
  if (!code || typeof saved.state !== "string" || saved.provider !== provider || !safeEqual(state, saved.state)) {
    return c.redirect(next === "/" ? "/?login=invalid" : next, 302);
  }

  const origin = originFromRequest(c.req.url, c.req.header("Host"));
  const redirectUri = `${origin}/auth/oauth/${provider}/callback`;
  const identity = provider === "github"
    ? await fetchGitHubIdentity(code, redirectUri, cfg).catch(() => null)
    : await fetchGoogleIdentity(code, redirectUri, cfg).catch(() => null);
  if (!identity) return c.redirect(next === "/" ? "/?login=invalid" : next, 302);

  let account = accountByEmail(identity.email);
  if (!account) {
    const expired = db.query("SELECT nick FROM accounts WHERE email = ? COLLATE NOCASE").get(identity.email) as { nick: string } | null;
    const allowed = !!expired || slircMode() === "public_playground" || devLinks;
    if (!allowed) return c.redirect("/?login=invalid", 302);
    account = await provisionAccount(expired?.nick ?? identity.nick, identity.email).catch((error) => {
      console.error("oauth signup failed:", error instanceof Error ? error.message : error);
      return null;
    });
    if (!account) return c.redirect("/?login=invalid", 302);
  }

  const firstVerification = !account.verifiedAt;
  if (firstVerification) completeFirstVerification(account.nick);
  startSession(c, account.nick);
  const provisioned = await sendOnboarding(account.nick);
  return c.redirect(onboardingDestination(next, firstVerification, provisioned), 302);
});
