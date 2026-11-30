// Connecting a GitHub repository: a member installs the Slirc GitHub App on a repository and gets
// a group for it, waiting for an admin's approval. This file holds the state that ties the trip
// to GitHub and back to one session, the checks a repository and its owner must pass, and the
// pending group that results. GitHub itself is reached only through github-app.ts.

import { createHash, randomBytes } from "node:crypto";
import { db } from "./db.ts";
import { ircChannelExists } from "./accounts.ts";
import { channelInfo } from "./rooms.ts";
import {
  DEFAULT_GROUP_CHANNELS, channelGroup, cleanLine, createPendingGroup, descriptionFrom, groupByRepo, groupChannelName, groupsOfGithubUser, isBlocked, validGroupSlug,
} from "./channel-groups.ts";
import { GithubError, exchangeCode, githubUser, installationRepos, readmeIntro, userInstallations, type GithubFetch, type GithubRepo, type GithubUser } from "./github-app.ts";

export const STATE_TTL_MS = 15 * 60_000;
export const MIN_ACCOUNT_AGE_MS = 90 * 24 * 60 * 60_000;
export const MAX_GROUPS_PER_GITHUB_USER = 2;

const sha = (value: string) => createHash("sha256").update(value).digest("hex");

// A random state for one trip to GitHub. Only its hash is kept, with the account and session that
// started it, so a state seen in a log or a referrer is useless to anyone else.
export function newConnectState(accountId: string, sessionToken: string, now = Date.now(), native = false): { state: string; challenge: string } {
  db.query("DELETE FROM github_connect_states WHERE expires_at < ? OR account_id = ?").run(now, accountId);
  const state = randomBytes(32).toString("base64url");
  // PKCE: GitHub gets the hash now and wants the verifier with the code, so a code lifted from
  // the address bar is worth nothing without this row.
  const verifier = randomBytes(48).toString("base64url");
  db.query("INSERT INTO github_connect_states (state_hash, account_id, session_hash, verifier, expires_at, native) VALUES (?, ?, ?, ?, ?, ?)").run(sha(state), accountId, sha(sessionToken), verifier, now + STATE_TTL_MS, native ? 1 : 0);
  return { state, challenge: createHash("sha256").update(verifier).digest("base64url") };
}

// The verifier, once, for a state this account's session started and that has not expired; null
// otherwise. The row goes whether or not it matched this caller, so a state is never tried twice.
export function takeConnectState(state: string, accountId: string, sessionToken: string, now = Date.now()): string | null {
  if (!/^[A-Za-z0-9_-]{20,100}$/.test(state)) return null;
  const row = db.query("DELETE FROM github_connect_states WHERE state_hash = ? RETURNING account_id, session_hash, verifier, expires_at").get(sha(state)) as { account_id: string; session_hash: string; verifier: string; expires_at: number } | null;
  return row && row.account_id === accountId && row.session_hash === sha(sessionToken) && row.expires_at >= now ? row.verifier : null;
}

// A state for signing in with GitHub. Nobody is signed in yet, so the row carries no account and
// is bound to a random value kept in a cookie of this browser instead. Other people's sign-ins
// are left alone; only expired rows go.
export function newSignInState(browserNonce: string, now = Date.now(), native = false): { state: string; challenge: string } {
  db.query("DELETE FROM github_connect_states WHERE expires_at < ?").run(now);
  const state = randomBytes(32).toString("base64url");
  const verifier = randomBytes(48).toString("base64url");
  db.query("INSERT INTO github_connect_states (state_hash, account_id, session_hash, verifier, expires_at, native) VALUES (?, '', ?, ?, ?, ?)").run(sha(state), sha(browserNonce), verifier, now + STATE_TTL_MS, native ? 1 : 0);
  return { state, challenge: createHash("sha256").update(verifier).digest("base64url") };
}

// Whether a state is a sign-in (no account) or a connect (an account), and whether it started in
// the Mac or iOS app, without spending it.
export function connectStateKind(state: string): { kind: "signin" | "connect"; native: boolean } | null {
  if (!/^[A-Za-z0-9_-]{20,100}$/.test(state)) return null;
  const row = db.query("SELECT account_id, native FROM github_connect_states WHERE state_hash = ?").get(sha(state)) as { account_id: string; native: number } | null;
  return row ? { kind: row.account_id ? "connect" : "signin", native: row.native === 1 } : null;
}

// Why a repository cannot have a group, in words for the person who asked. null means it can.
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

// A short name from the repository name, then with a digit, whose five channel names are all
// free. An existing channel is never taken over for a group nobody has approved yet.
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

// install: the App is on no repository this person could connect yet, so they go and install it.
// pick: the app is on several repositories this person could connect, so the page asks which.
export type ConnectResult = { ok: true; slug: string; repo: string } | { ok: false; reason: string; install?: true; pick?: string[] };

// The repositories offered to pick from, kept on the server for a few minutes with the GitHub
// account they came from. They were listed with this person's own token, so a pick can only be
// one of them. The token itself is not kept.
const PICK_TTL_MS = 15 * 60_000;
const pickKey = (accountId: string) => `github-pick:${accountId}`;
type Pick = { user: GithubUser; repos: (GithubRepo & { intro: string | null })[]; expiresAt: number };
// The README is read for each repository offered, with the token while it is still here.
const PICK_MAX = 10;

// Makes the pending group for one repository, after the same checks whichever way it was chosen.
function connectChosen(repo: GithubRepo, user: GithubUser, intro: string | null, accountId: string, now: number, slug: string | null): ConnectResult {
  const refusal = connectRefusal(repo, user, intro !== null, now);
  if (refusal) return { ok: false, reason: refusal };
  if (!slug) return { ok: false, reason: `The name ${repo.name} is taken here. Ask an admin for help.` };
  createPendingGroup({
    // One description: the repository's own, or the opening of its README when it has none.
    slug, name: cleanLine(repo.name, 40) || slug, description: descriptionFrom(repo.description) || descriptionFrom(intro ?? ""),
    repo: repo.fullName, iconUrl: "", githubId: user.id, githubLogin: user.login, createdBy: accountId,
  });
  return { ok: true, slug, repo: repo.fullName };
}

// The repository picked on the page, from the list the last trip to GitHub kept for this account.
// A refused pick leaves the list, so another can be picked; a project made from it ends it.
export async function connectPicked(input: { accountId: string; repo: string; fetcher?: GithubFetch; now?: number }): Promise<ConnectResult> {
  const now = input.now ?? Date.now();
  const row = db.query("SELECT value FROM meta WHERE key = ?").get(pickKey(input.accountId)) as { value: string } | null;
  let pick: Pick | null = null;
  try { pick = row ? JSON.parse(row.value) as Pick : null; } catch { pick = null; }
  if (!pick || pick.expiresAt < now) return { ok: false, reason: "That list expired. Press Connect a GitHub repo again." };
  const repo = pick.repos.find((item) => item.fullName.toLowerCase() === input.repo.trim().toLowerCase());
  if (!repo) return { ok: false, reason: "Pick one of the repositories listed." };
  if (groupByRepo(repo.fullName)) return { ok: false, reason: `${repo.fullName} is already a project here.` };
  const result = connectChosen(repo, pick.user, repo.intro, input.accountId, now, await freeGroupSlug(repo.name));
  if (result.ok) db.query("DELETE FROM meta WHERE key = ?").run(pickKey(input.accountId));
  return result;
}

// The callback's work after its state checked out: who is this on GitHub, which repository did
// they install the App on, may it have a group. The user token is used here and then dropped.
export async function connectRepository(input: { code: string; verifier: string; accountId: string; fetcher?: GithubFetch; now?: number }): Promise<ConnectResult> {
  const now = input.now ?? Date.now();
  try {
    const token = await exchangeCode(input.code, input.verifier, input.fetcher);
    const user = await githubUser(token, input.fetcher);
    // Everything comes from what GitHub lists for this person's own token: the installations they
    // can reach and the repositories in them. Nothing from the address bar names a repository, so
    // nobody can point this at a repository someone else administers.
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
    // With the app on several repositories, only the ones this person could connect are offered.
    const able = fresh.length > 1 ? fresh.filter((item) => item.admin && !item.isPrivate && !item.fork) : fresh;
    if (!able.length) return { ok: false, reason: "None of the repositories the app is on can be connected. You need admin permission on a public repository that isn't a fork." };
    if (able.length > 1) {
      const offered = able.slice(0, PICK_MAX);
      const repos = [];
      for (const item of offered) repos.push({ ...item, intro: await readmeIntro(token, item.fullName, input.fetcher) });
      const kept: Pick = { user, repos, expiresAt: now + PICK_TTL_MS };
      db.query("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(pickKey(input.accountId), JSON.stringify(kept));
      return { ok: false, reason: "Pick the repository for your project.", pick: offered.map((item) => item.fullName) };
    }
    const repo = able[0]!;
    const intro = await readmeIntro(token, repo.fullName, input.fetcher);
    return connectChosen(repo, user, intro, input.accountId, now, await freeGroupSlug(repo.name));
  } catch (error) {
    if (error instanceof GithubError) return { ok: false, reason: error.message };
    throw error;
  }
}
