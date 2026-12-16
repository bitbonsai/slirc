import { parseRepo, repoLabel } from "./github-projects.ts";
import { configuredAppOrigin } from "./request-security.ts";

export type GithubFetch = (url: string, init: RequestInit) => Promise<Response>;
export type GithubUser = { id: string; login: string; createdAt: number };
export type GithubRepo = {
  fullName: string; name: string; description: string; isPrivate: boolean; fork: boolean; admin: boolean;
  license: boolean; avatarUrl: string;

  pushedAt: number;
};

const API = "https://api.github.com";
const TOKEN_URL = "https://github.com/login/oauth/access_token";
const API_VERSION = "2026-03-10";
const AUTHORIZE_URL = "https://github.com/login/oauth/authorize";
const MAX_INSTALLATIONS = 20;
const TIMEOUT_MS = 10_000;
const MAX_BODY_BYTES = 2 * 1024 * 1024;

const REPOS_PER_PAGE = 100;
const MAX_REPO_PAGES = 10;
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

export const callbackUrl = (): string => `${configuredAppOrigin()}/api/github/callback`;

export function authorizeUrl(state: string): string | null {
  const app = githubApp();
  if (!app) return null;
  const query = new URLSearchParams({ client_id: app.clientId, redirect_uri: callbackUrl(), state });
  return `${AUTHORIZE_URL}?${query}`;
}

export function installUrl(): string | null {
  const app = githubApp();
  return app ? `https://github.com/apps/${app.slug}/installations/new` : null;
}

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

export async function exchangeCode(code: string, fetcher: GithubFetch = fetch): Promise<string> {
  const app = githubApp();
  if (!app) throw new GithubError("GitHub is not set up here.");
  const { status, text } = await call(fetcher, TOKEN_URL, {
    method: "POST", headers: { Accept: "application/json", "Content-Type": "application/json", "User-Agent": "slirc" },

    body: JSON.stringify({ client_id: app.clientId, client_secret: app.clientSecret, code, redirect_uri: callbackUrl() }),
  });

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

export async function userInstallations(token: string, fetcher: GithubFetch = fetch): Promise<string[]> {
  const { status, text } = await call(fetcher, `${API}/user/installations?per_page=100`, { headers: apiHeaders(token) });
  const body = json(text);
  if (status !== 200 || !Array.isArray(body?.installations)) throw new GithubError("GitHub did not list where the app is installed.");
  return body.installations.map((item: any) => item?.id).filter((id: unknown) => Number.isSafeInteger(id) && (id as number) > 0).slice(0, MAX_INSTALLATIONS).map(String);
}

export async function installationRepos(token: string, installationId: string, fetcher: GithubFetch = fetch): Promise<GithubRepo[]> {
  if (!/^[0-9]{1,20}$/.test(installationId)) throw new GithubError("GitHub sent no installation.");
  const items: any[] = [];
  for (let page = 1; page <= MAX_REPO_PAGES; page++) {
    const { status, text } = await call(fetcher, `${API}/user/installations/${installationId}/repositories?per_page=${REPOS_PER_PAGE}&page=${page}`, { headers: apiHeaders(token) });
    const body = json(text);
    if (status !== 200 || !Array.isArray(body?.repositories)) throw new GithubError("GitHub did not list the repositories of that installation.");
    items.push(...body.repositories.slice(0, REPOS_PER_PAGE));

    if (body.repositories.length < REPOS_PER_PAGE || (Number.isSafeInteger(body.total_count) && items.length >= body.total_count)) break;
  }
  const repos: GithubRepo[] = [];
  for (const item of items) {
    const repo = parseRepo(item?.full_name);
    if (!repo) continue;
    const avatar = typeof item.owner?.avatar_url === "string" && /^https:\/\/avatars[0-9]*\.githubusercontent\.com\/[A-Za-z0-9/_.?=&%-]{1,200}$/.test(item.owner.avatar_url) ? item.owner.avatar_url : "";
    repos.push({
      fullName: repoLabel(repo), name: repo.name, description: typeof item.description === "string" ? item.description : "",

      isPrivate: item.private !== false || (item.visibility !== undefined && item.visibility !== "public"),
      fork: item.fork !== false, admin: item.permissions?.admin === true,
      license: !!item.license && typeof item.license === "object", avatarUrl: avatar,
      pushedAt: Date.parse(typeof item.pushed_at === "string" ? item.pushed_at : "") || 0,
    });
  }
  return repos;
}

export async function repoHomepage(fullName: string, fetcher: GithubFetch = fetch): Promise<string | null> {
  const repo = parseRepo(fullName);
  if (!repo) return null;
  try {
    const { status, text } = await call(fetcher, `${API}/repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}`, { headers: { Accept: "application/vnd.github+json", "X-GitHub-Api-Version": API_VERSION, "User-Agent": "slirc" } });
    const homepage = status === 200 ? json(text)?.homepage : null;
    if (typeof homepage !== "string" || homepage.length > 300 || /[\s\x00-\x1f]/.test(homepage)) return null;
    const url = new URL(homepage);

    return url.protocol === "https:" && !url.username && !url.password && !/(^|\.)github\.com$/i.test(url.hostname) ? url.href : null;
  } catch {
    return null;
  }
}

export const README_MAX_BYTES = 200 * 1024;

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

export async function readmeIntro(token: string, fullName: string, fetcher: GithubFetch = fetch): Promise<string | null> {
  const repo = parseRepo(fullName);
  if (!repo) throw new GithubError("That is not a repository.");
  const { status, text } = await call(fetcher, `${API}/repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}/readme`, { headers: apiHeaders(token, "application/vnd.github.raw+json") });
  if (status === 404) return null;
  if (status !== 200) throw new GithubError("GitHub did not return the README.");
  return plainIntro(text) || null;
}
