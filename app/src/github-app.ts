// GitHub App onboarding: every call Slirc makes to GitHub goes through here, and nothing else in
// the app talks to GitHub. A member installs the App on a repository; the callback exchanges the
// one-time code for a user token, which is used for the checks below and then dropped. It is
// never stored, logged or returned.
//
// Configuration is read from the environment at call time. With GITHUB_APP_SLUG,
// GITHUB_APP_CLIENT_ID or GITHUB_APP_CLIENT_SECRET unset the feature is off: no button, and the
// routes answer 404. GITHUB_APP_WEBHOOK_SECRET turns the webhook on. GITHUB_APP_ID and
// GITHUB_APP_PRIVATE_KEY are not needed yet: nothing here acts as the App itself.
//
// GitHub endpoints used, as GitHub documents them (read 29 Nov 2026, API version 2026-03-10):
// github.com/login/oauth/authorize with state, the code exchange at
// github.com/login/oauth/access_token, GET /user, GET /user/installations,
// GET /user/installations/{installation_id}/repositories, GET /user/emails (the App needs the
// "Email addresses" read permission for sign-in) and GET /repos/{owner}/{repo}/readme.
// Not documented, so nothing depends on them: the install page address carrying a state, and
// installation_id or setup_action arriving at the callback.

import { parseRepo, repoLabel } from "./github-projects.ts";
import { configuredAppOrigin } from "./request-security.ts";

export type GithubFetch = (url: string, init: RequestInit) => Promise<Response>;
export type GithubUser = { id: string; login: string; createdAt: number };
export type GithubRepo = {
  fullName: string; name: string; description: string; isPrivate: boolean; fork: boolean; admin: boolean;
  license: boolean; avatarUrl: string;
};

const API = "https://api.github.com";
const TOKEN_URL = "https://github.com/login/oauth/access_token";
const API_VERSION = "2026-03-10";
const AUTHORIZE_URL = "https://github.com/login/oauth/authorize";
const MAX_INSTALLATIONS = 20;
const TIMEOUT_MS = 10_000;
const MAX_BODY_BYTES = 2 * 1024 * 1024;
const MAX_REPOS = 100;
export const README_INTRO_LENGTH = 400;

export class GithubError extends Error {}

const env = (name: string) => (process.env[name] || "").trim();
const SLUG = /^[A-Za-z0-9][A-Za-z0-9-]{0,98}$/;

export function githubApp(): { slug: string; clientId: string; clientSecret: string } | null {
  const slug = env("GITHUB_APP_SLUG"), clientId = env("GITHUB_APP_CLIENT_ID"), clientSecret = env("GITHUB_APP_CLIENT_SECRET");
  return SLUG.test(slug) && clientId && clientSecret ? { slug, clientId, clientSecret } : null;
}

export const githubAppEnabled = () => githubApp() !== null;
export const githubWebhookSecret = () => env("GITHUB_APP_WEBHOOK_SECRET");

// Where GitHub sends the browser back: this instance's own callback. Without it GitHub uses the
// first callback URL on the App, so every instance sharing one App would land on that one. The
// origin comes from configuration, never from the request's Host header, which anyone can set.
// The address must also be listed as a callback URL on the App.
export const callbackUrl = (): string => `${configuredAppOrigin()}/api/github/callback`;

// Where a member starts: GitHub's authorize page, the one place GitHub documents handing `state`
// back. No PKCE: GitHub refused a valid S256 challenge for this App (30 Nov 2026), and PKCE guards
// public clients. Slirc is a confidential one: the code is spent only here, with the client
// secret, and only with a one-use state bound to the session or browser that started the trip.
export function authorizeUrl(state: string): string | null {
  const app = githubApp();
  if (!app) return null;
  const query = new URLSearchParams({ client_id: app.clientId, redirect_uri: callbackUrl(), state });
  return `${AUTHORIZE_URL}?${query}`;
}

// Where a member goes when the App is not on a repository yet. GitHub is not documented to
// carry a state through an install, so nothing depends on one coming back from here.
export function installUrl(): string | null {
  const app = githubApp();
  return app ? `https://github.com/apps/${app.slug}/installations/new` : null;
}

// One request to GitHub: a fixed host, a time limit, no redirects followed, a bounded body.
async function call(fetcher: GithubFetch, url: string, init: RequestInit): Promise<{ status: number; text: string }> {
  const host = new URL(url).host;
  if (host !== "api.github.com" && host !== "github.com") throw new GithubError("unexpected GitHub host");
  let response: Response;
  try {
    response = await fetcher(url, { ...init, redirect: "manual", signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch {
    throw new GithubError("GitHub did not answer.");
  }
  if (response.status >= 300 && response.status < 400) throw new GithubError("GitHub sent an unexpected redirect.");
  const reader = response.body?.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (reader) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > MAX_BODY_BYTES) { await reader.cancel().catch(() => {}); throw new GithubError("GitHub's answer was too large."); }
    chunks.push(value);
  }
  return { status: response.status, text: Buffer.concat(chunks).toString("utf8") };
}

const json = (text: string): any => { try { return JSON.parse(text); } catch { return null; } };
const apiHeaders = (token: string, accept = "application/vnd.github+json") => ({ Accept: accept, Authorization: `Bearer ${token}`, "X-GitHub-Api-Version": API_VERSION, "User-Agent": "slirc" });

// The one-time code from the callback for a user token. The token leaves this module only as
// the argument of the calls below.
export async function exchangeCode(code: string, fetcher: GithubFetch = fetch): Promise<string> {
  const app = githubApp();
  if (!app) throw new GithubError("GitHub is not set up here.");
  const { status, text } = await call(fetcher, TOKEN_URL, {
    method: "POST", headers: { Accept: "application/json", "Content-Type": "application/json", "User-Agent": "slirc" },
    // The same callback as the authorize step, so GitHub can check they match.
    body: JSON.stringify({ client_id: app.clientId, client_secret: app.clientSecret, code, redirect_uri: callbackUrl() }),
  });
  // GitHub answers in JSON when asked; the shape of a refusal is not documented, so a
  // form-encoded answer is read too. Anything without a token is a refusal.
  const body = json(text);
  const token = status !== 200 ? "" : typeof body?.access_token === "string" ? body.access_token : body ? "" : new URLSearchParams(text).get("access_token") ?? "";
  if (!/^[A-Za-z0-9_.-]{20,512}$/.test(token)) throw new GithubError("GitHub did not accept the sign-in. Try connecting again.");
  return token;
}

export async function githubUser(token: string, fetcher: GithubFetch = fetch): Promise<GithubUser> {
  const { status, text } = await call(fetcher, `${API}/user`, { headers: apiHeaders(token) });
  const body = json(text);
  const createdAt = Date.parse(typeof body?.created_at === "string" ? body.created_at : "");
  if (status !== 200 || !Number.isSafeInteger(body?.id) || body.id <= 0 || typeof body.login !== "string" || !/^[A-Za-z0-9-]{1,39}$/.test(body.login) || Number.isNaN(createdAt)) {
    throw new GithubError("GitHub did not say who you are. Try connecting again.");
  }
  return { id: String(body.id), login: body.login, createdAt };
}

// The person's primary email on GitHub and whether GitHub has verified it, or null when GitHub
// lists none. Sign-in links a Slirc account by this address, so only a verified one is ever used.
export async function githubPrimaryEmail(token: string, fetcher: GithubFetch = fetch): Promise<{ email: string; verified: boolean } | null> {
  const { status, text } = await call(fetcher, `${API}/user/emails?per_page=100`, { headers: apiHeaders(token) });
  const body = json(text);
  if (status !== 200 || !Array.isArray(body)) throw new GithubError("GitHub did not share your email address. Try signing in again.");
  const primary = body.find((item: any) => item?.primary === true && typeof item.email === "string");
  return primary ? { email: primary.email.trim().toLowerCase(), verified: primary.verified === true } : null;
}

// The installations of this App that this person can reach, as ids.
export async function userInstallations(token: string, fetcher: GithubFetch = fetch): Promise<string[]> {
  const { status, text } = await call(fetcher, `${API}/user/installations?per_page=100`, { headers: apiHeaders(token) });
  const body = json(text);
  if (status !== 200 || !Array.isArray(body?.installations)) throw new GithubError("GitHub did not list where the app is installed.");
  return body.installations.map((item: any) => item?.id).filter((id: unknown) => Number.isSafeInteger(id) && (id as number) > 0).slice(0, MAX_INSTALLATIONS).map(String);
}

// The repositories of one installation that this person can reach. GitHub answers 404 for an
// installation the token's owner has no access to, so someone else's installation id gets nothing.
export async function installationRepos(token: string, installationId: string, fetcher: GithubFetch = fetch): Promise<GithubRepo[]> {
  if (!/^[0-9]{1,20}$/.test(installationId)) throw new GithubError("GitHub sent no installation.");
  const { status, text } = await call(fetcher, `${API}/user/installations/${installationId}/repositories?per_page=${MAX_REPOS}`, { headers: apiHeaders(token) });
  const body = json(text);
  if (status !== 200 || !Array.isArray(body?.repositories)) throw new GithubError("GitHub did not list the repositories of that installation.");
  const repos: GithubRepo[] = [];
  for (const item of body.repositories.slice(0, MAX_REPOS)) {
    const repo = parseRepo(item?.full_name);
    if (!repo) continue;
    const avatar = typeof item.owner?.avatar_url === "string" && /^https:\/\/avatars[0-9]*\.githubusercontent\.com\/[A-Za-z0-9/_.?=&%-]{1,200}$/.test(item.owner.avatar_url) ? item.owner.avatar_url : "";
    repos.push({
      fullName: repoLabel(repo), name: repo.name, description: typeof item.description === "string" ? item.description : "",
      // Anything not plainly public counts as private.
      isPrivate: item.private !== false || (item.visibility !== undefined && item.visibility !== "public"),
      fork: item.fork !== false, admin: item.permissions?.admin === true,
      license: !!item.license && typeof item.license === "object", avatarUrl: avatar,
    });
  }
  return repos;
}

// The homepage a public repository names, read without signing in, or null. GitHub limits these
// calls per address, so a refusal is simply no homepage.
export async function repoHomepage(fullName: string, fetcher: GithubFetch = fetch): Promise<string | null> {
  const repo = parseRepo(fullName);
  if (!repo) return null;
  try {
    const { status, text } = await call(fetcher, `${API}/repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}`, { headers: { Accept: "application/vnd.github+json", "X-GitHub-Api-Version": API_VERSION, "User-Agent": "slirc" } });
    const homepage = status === 200 ? json(text)?.homepage : null;
    if (typeof homepage !== "string" || homepage.length > 300 || /[\s\x00-\x1f]/.test(homepage)) return null;
    const url = new URL(homepage);
    // The repository's own page on GitHub is not a project site.
    return url.protocol === "https:" && !url.username && !url.password && !/(^|\.)github\.com$/i.test(url.hostname) ? url.href : null;
  } catch {
    return null;
  }
}

// What a public repository says about itself, read without signing in: its name as GitHub
// writes it, its one-line description and its homepage. null when GitHub cannot be reached, the
// repository is not found or not public, or the call was refused (they are limited per address).
// Every field is text from outside: the caller cleans and cuts it before keeping any of it.
export async function repoFacts(fullName: string, fetcher: GithubFetch = fetch): Promise<{ name: string; description: string; homepage: string } | null> {
  const repo = parseRepo(fullName);
  if (!repo) return null;
  try {
    const { status, text } = await call(fetcher, `${API}/repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}`, { headers: { Accept: "application/vnd.github+json", "X-GitHub-Api-Version": API_VERSION, "User-Agent": "slirc" } });
    const body = status === 200 ? json(text) : null;
    if (!body || typeof body !== "object") return null;
    const field = (value: unknown) => (typeof value === "string" ? value.slice(0, 2_000) : "");
    // The name must be this repository's own, whatever else the answer holds.
    const name = field(body.name);
    return { name: parseRepo(`${repo.owner}/${name}`) ? name : repo.name, description: field(body.description), homepage: field(body.homepage) };
  } catch {
    return null;
  }
}

// The README's first real paragraph as plain text: headings, badges, pictures and one-word
// lines are passed over. "" when there is none.
export function readmeFirstParagraph(readme: string, max = 200): string {
  for (const block of readme.replace(/\r\n?/g, "\n").replace(/<!--[\s\S]*?-->/g, "").replace(/```[\s\S]*?(?:```|$)/g, "\n\n").split(/\n\s*\n/)) {
    const lines = block.split("\n").filter((line) => !/^\s{0,3}#{1,6}\s/.test(line) && !/^\s*<h[1-6]\b/i.test(line) && !/^\s*(=+|-+)\s*$/.test(line));
    const text = plainIntro(lines.join(" "), max);
    if (text.length >= 20 && /\s/.test(text)) return text;
  }
  return "";
}

export const README_MAX_BYTES = 200 * 1024;

// A public repository's README as its raw text, read without signing in, or null: no README, a
// refusal (these calls are limited per address), or one larger than README_MAX_BYTES. A README
// is never cut short, since half a document could end in the middle of a code block.
export async function repoReadme(fullName: string, fetcher: GithubFetch = fetch): Promise<string | null> {
  const repo = parseRepo(fullName);
  if (!repo) return null;
  try {
    const { status, text } = await call(fetcher, `${API}/repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}/readme`, { headers: { Accept: "application/vnd.github.raw+json", "X-GitHub-Api-Version": API_VERSION, "User-Agent": "slirc" } });
    if (status !== 200 || !text.trim() || Buffer.byteLength(text, "utf8") > README_MAX_BYTES) return null;
    return text.replace(/\x00/g, "");
  } catch {
    return null;
  }
}

// Markdown and HTML down to one plain paragraph: the first words of the README, for the group.
export function plainIntro(readme: string, max = README_INTRO_LENGTH): string {
  const text = readme
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/<[^>]{0,2000}>/g, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+\.)\s+/gm, "")
    .replace(/^\s*(=+|-+)\s*$/gm, " ")
    .replace(/[*_`~|]/g, "")
    .replace(/[\x00-\x1f\x7f]+/g, " ")
    .replace(/[<>]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

// The README's opening as plain text, or null when the repository has none.
export async function readmeIntro(token: string, fullName: string, fetcher: GithubFetch = fetch): Promise<string | null> {
  const repo = parseRepo(fullName);
  if (!repo) throw new GithubError("That is not a repository.");
  const { status, text } = await call(fetcher, `${API}/repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}/readme`, { headers: apiHeaders(token, "application/vnd.github.raw+json") });
  if (status === 404) return null;
  if (status !== 200) throw new GithubError("GitHub did not return the README.");
  return plainIntro(text) || null;
}
