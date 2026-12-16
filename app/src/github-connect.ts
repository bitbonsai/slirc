import { createHash, randomBytes } from "node:crypto";
import { db } from "./db.ts";
import { ircChannelExists } from "./accounts.ts";
import { channelInfo } from "./rooms.ts";
import {
  DEFAULT_GROUP_CHANNELS, channelGroup, cleanLine, createPendingGroup, descriptionFrom, groupByRepo, groupChannelName, groupsOfGithubUser, isBlocked, validGroupSlug,
} from "./channel-groups.ts";
import { GithubError, exchangeCode, githubUser, installationRepos, plainIntro, readmeIntro, repoReadme, userInstallations, type GithubFetch, type GithubRepo, type GithubUser } from "./github-app.ts";

export const STATE_TTL_MS = 15 * 60_000;
export const MIN_ACCOUNT_AGE_MS = 90 * 24 * 60 * 60_000;
export const MAX_GROUPS_PER_GITHUB_USER = 2;

const sha = (value: string) => createHash("sha256").update(value).digest("hex");

export function newConnectState(accountId: string, sessionToken: string, now = Date.now()): { state: string } {
  db.query("DELETE FROM github_connect_states WHERE expires_at < ? OR account_id = ?").run(now, accountId);
  const state = randomBytes(32).toString("base64url");

  db.query("INSERT INTO github_connect_states (state_hash, account_id, session_hash, verifier, expires_at) VALUES (?, ?, ?, '', ?)").run(sha(state), accountId, sha(sessionToken), now + STATE_TTL_MS);
  return { state };
}

export function takeConnectState(state: string, accountId: string, sessionToken: string, now = Date.now()): boolean {
  if (!/^[A-Za-z0-9_-]{20,100}$/.test(state)) return false;
  const row = db.query("DELETE FROM github_connect_states WHERE state_hash = ? RETURNING account_id, session_hash, expires_at").get(sha(state)) as { account_id: string; session_hash: string; expires_at: number } | null;
  return !!row && row.account_id === accountId && row.session_hash === sha(sessionToken) && row.expires_at >= now;
}

export function connectRefusal(repo: GithubRepo, user: GithubUser, hasReadme: boolean, now = Date.now()): string | null {
  if (isBlocked("repo", repo.fullName) || isBlocked("github_user", user.id)) return "This repository can't be connected here.";
  if (!repo.admin) return `You need admin permission on ${repo.fullName} to connect it.`;
  if (repo.isPrivate) return "Only public repositories can be connected.";
  if (repo.fork) return "Forks can't be connected. Connect the original repository.";
  if (!hasReadme) return `${repo.fullName} needs a README before it can be connected.`;
  if (!repo.license) return `${repo.fullName} needs a license before it can be connected.`;
  if (now - user.createdAt < MIN_ACCOUNT_AGE_MS) return "Your GitHub account must be at least 90 days old.";
  if (groupsOfGithubUser(user.id) >= MAX_GROUPS_PER_GITHUB_USER) return `A GitHub account can connect up to ${MAX_GROUPS_PER_GITHUB_USER} repositories.`;
  return null;
}

export async function freeGroupSlug(repoName: string): Promise<string | null> {
  const base = repoName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").replace(/^[0-9]+/, "");
  const candidates = [base.slice(0, 16), ...[2, 3, 4, 5].map((n) => `${base.slice(0, 15)}${n}`)].map((value) => value.replace(/-+$/, ""));
  for (const candidate of candidates) {
    const slug = validGroupSlug(candidate);
    if (!slug || channelGroup(slug)) continue;
    let free = true;
    for (const name of DEFAULT_GROUP_CHANNELS) {
      const channel = groupChannelName(slug, name);
      if (!channel || channelInfo(channel) || await ircChannelExists(channel)) { free = false; break; }
    }
    if (free) return slug;
  }
  return null;
}

export type PickItem = { name: string; fullName: string; description: string; pushedAt: string };
export type ConnectResult = { ok: true; slug: string; repo: string } | { ok: false; reason: string; install?: true; pick?: PickItem[] };

const PICK_TTL_MS = 15 * 60_000;
const pickKey = (accountId: string) => `github-pick:${accountId}`;
type Pick = { user: GithubUser; repos: GithubRepo[]; expiresAt: number };

function connectChosen(repo: GithubRepo, user: GithubUser, intro: string | null, accountId: string, now: number, slug: string | null): ConnectResult {
  const refusal = connectRefusal(repo, user, intro !== null, now);
  if (refusal) return { ok: false, reason: refusal };
  if (!slug) return { ok: false, reason: `The name ${repo.name} is taken here. Ask an admin for help.` };
  createPendingGroup({

    slug, name: cleanLine(repo.name, 40) || slug, description: descriptionFrom(repo.description) || descriptionFrom(intro ?? ""),
    repo: repo.fullName, iconUrl: "", githubId: user.id, githubLogin: user.login, createdBy: accountId,
  });
  return { ok: true, slug, repo: repo.fullName };
}

export async function connectPicked(input: { accountId: string; repo: string; fetcher?: GithubFetch; now?: number }): Promise<ConnectResult> {
  const now = input.now ?? Date.now();
  const row = db.query("SELECT value FROM meta WHERE key = ?").get(pickKey(input.accountId)) as { value: string } | null;
  let pick: Pick | null = null;
  try { pick = row ? JSON.parse(row.value) as Pick : null; } catch { pick = null; }
  if (!pick || pick.expiresAt < now) return { ok: false, reason: "That list expired. Press Connect a GitHub repo again." };
  const repo = pick.repos.find((item) => item.fullName.toLowerCase() === input.repo.trim().toLowerCase());
  if (!repo) return { ok: false, reason: "Pick one of the repositories listed." };
  if (groupByRepo(repo.fullName)) return { ok: false, reason: `${repo.fullName} is already a project here.` };
  const readme = await repoReadme(repo.fullName, input.fetcher);
  const result = connectChosen(repo, pick.user, readme === null ? null : plainIntro(readme) || null, input.accountId, now, await freeGroupSlug(repo.name));
  if (result.ok) db.query("DELETE FROM meta WHERE key = ?").run(pickKey(input.accountId));
  return result;
}

export async function connectRepository(input: { code: string; accountId: string; fetcher?: GithubFetch; now?: number }): Promise<ConnectResult> {
  const now = input.now ?? Date.now();
  try {
    const token = await exchangeCode(input.code, input.fetcher);
    const user = await githubUser(token, input.fetcher);

    const seen = new Set<string>();
    const fresh: GithubRepo[] = [];
    for (const installation of await userInstallations(token, input.fetcher)) {
      for (const item of await installationRepos(token, installation, input.fetcher)) {
        const key = item.fullName.toLowerCase();
        if (seen.has(key) || groupByRepo(item.fullName)) continue;
        seen.add(key);
        fresh.push(item);
      }
    }
    if (!fresh.length) return { ok: false, install: true, reason: "Install the Slirc app on the repository you want to connect, then press Connect a GitHub repo again." };

    const able = fresh.length > 1 ? fresh.filter((item) => item.admin && !item.isPrivate && !item.fork).sort((a, b) => b.pushedAt - a.pushedAt) : fresh;
    if (!able.length) return { ok: false, reason: "None of the repositories the app is on can be connected. You need admin permission on a public repository that isn't a fork." };
    if (able.length > 1) {
      const kept: Pick = { user, repos: able, expiresAt: now + PICK_TTL_MS };
      db.query("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(pickKey(input.accountId), JSON.stringify(kept));
      const pick = able.map((item) => ({ name: item.name, fullName: item.fullName, description: descriptionFrom(item.description), pushedAt: item.pushedAt ? new Date(item.pushedAt).toISOString() : "" }));
      return { ok: false, reason: "Pick the repository for your project.", pick };
    }
    const repo = able[0]!;
    const intro = await readmeIntro(token, repo.fullName, input.fetcher);
    return connectChosen(repo, user, intro, input.accountId, now, await freeGroupSlug(repo.name));
  } catch (error) {
    if (error instanceof GithubError) return { ok: false, reason: error.message };
    throw error;
  }
}
