import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { db } from "./db.ts";

const OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const NAME = /^[A-Za-z0-9._-]{1,100}$/;
const CHANNEL = /^#[a-z][a-z0-9_-]{1,31}$/;
const RESERVED_CHANNEL_PREFIX = /^#(?:t|dm|g)-/i;
const SIGNATURE = /^sha256=([0-9a-f]{64})$/i;
const ISSUE_ACTIONS = ["opened", "reopened", "closed"];

export type ProjectRepo = { owner: string; name: string };
export type ProjectBinding = {
  channel: string;
  repo: string;
  repoOwner: string;
  repoName: string;
  creatorNick: string;
  webhookSecret: string;
  createdAt: string;
};

export function parseRepo(value: unknown): ProjectRepo | null {
  if (typeof value !== "string") return null;
  const match = value.trim().match(/^([^/\s]+)\/([^/\s]+)$/);
  if (!match || !OWNER.test(match[1]) || !NAME.test(match[2])) return null;

  if (match[2] === "." || match[2] === "..") return null;
  return { owner: match[1], name: match[2] };
}

export function parseRepoInput(value: unknown): ProjectRepo | null {
  if (typeof value !== "string") return null;
  const pasted = value.trim().match(/^(?:https?:\/\/)?(?:www\.)?github\.com\/([^/\s?#]+\/[^/\s?#]+?)(?:\.git)?\/?$/i);
  return parseRepo(pasted ? pasted[1] : value);
}

export function repoLabel(repo: ProjectRepo): string {
  return `${repo.owner}/${repo.name}`;
}

function channelSlug(value: string): string | null {
  const slug = value.toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^[-_]+|[-_]+$/g, "").slice(0, 32);
  const channel = `#${slug}`;
  if (!CHANNEL.test(channel) || RESERVED_CHANNEL_PREFIX.test(channel)) return null;
  return channel;
}

export function channelCandidates(repo: ProjectRepo): string[] {
  const candidates = [channelSlug(repo.name), channelSlug(`${repo.owner}-${repo.name}`)];
  return [...new Set(candidates.filter((channel): channel is string => !!channel))];
}

export function verifyGithubSignature(secret: string, rawBody: string | Uint8Array, signatureHeader: string): boolean {
  if (!secret) return false;
  const match = SIGNATURE.exec((signatureHeader || "").trim());
  if (!match) return false;
  const expected = createHmac("sha256", secret).update(rawBody).digest();
  const given = Buffer.from(match[1], "hex");
  return given.length === expected.length && timingSafeEqual(given, expected);
}

export function newWebhookSecret(): string {
  return randomBytes(32).toString("hex");
}

type Row = { channel: string; repo_owner: string; repo_name: string; creator_nick: string; webhook_secret: string; created_at: string };
const binding = (row: Row): ProjectBinding => ({
  channel: row.channel,
  repo: `${row.repo_owner}/${row.repo_name}`,
  repoOwner: row.repo_owner,
  repoName: row.repo_name,
  creatorNick: row.creator_nick,
  webhookSecret: row.webhook_secret,
  createdAt: row.created_at,
});

const COLUMNS = "channel, repo_owner, repo_name, creator_nick, webhook_secret, created_at";

export function projectBinding(repo: ProjectRepo): ProjectBinding | null {
  const row = db.query(`SELECT ${COLUMNS} FROM project_repos WHERE lower(repo_owner) = lower(?) AND lower(repo_name) = lower(?)`)
    .get(repo.owner, repo.name) as Row | null;
  return row ? binding(row) : null;
}

export function projectBindings(): ProjectBinding[] {
  return (db.query(`SELECT ${COLUMNS} FROM project_repos ORDER BY channel`).all() as Row[]).map(binding);
}

export function bindProject(channel: string, repo: ProjectRepo, creatorNick: string): ProjectBinding {
  const row: Row = {
    channel,
    repo_owner: repo.owner,
    repo_name: repo.name,
    creator_nick: creatorNick,
    webhook_secret: newWebhookSecret(),
    created_at: new Date().toISOString(),
  };
  db.query(`INSERT INTO project_repos (${COLUMNS}) VALUES (?, ?, ?, ?, ?, ?)`)
    .run(row.channel, row.repo_owner, row.repo_name, row.creator_nick, row.webhook_secret, row.created_at);
  return binding(row);
}

type GithubItem = { number?: unknown; title?: unknown; html_url?: unknown; user?: { login?: unknown }; labels?: { name?: unknown }[]; merged?: unknown; merged_at?: unknown };
type GithubRelease = { tag_name?: unknown; name?: unknown; body?: unknown; html_url?: unknown; author?: { login?: unknown }; draft?: unknown };
type GithubPayload = { action?: unknown; issue?: GithubItem; pull_request?: GithubItem; discussion?: GithubItem; release?: GithubRelease };
const DISCUSSION_ACTIONS: Record<string, string> = { created: "opened", closed: "closed", reopened: "reopened", answered: "answered" };

const oneLine = (value: unknown, max: number): string =>
  typeof value === "string" ? value.replace(/[\x00-\x1f\x7f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max) : "";

function labelsOf(item: GithubItem | undefined): string[] {
  if (!Array.isArray(item?.labels)) return [];
  return item.labels.map((label) => oneLine(label?.name, 40)).filter(Boolean).slice(0, 6);
}

function githubUrl(value: unknown, repo: string, kind: "issues" | "pull" | "discussions", number: number): string {
  const url = oneLine(value, 300);
  if (/^https:\/\/github\.com\//.test(url)) return url;
  return `https://github.com/${repo}/${kind}/${number}`;
}

const MAX_RELEASE_BULLETS = 12;
const MAX_RELEASE_BULLET_CHARS = 240;
const MAX_RELEASE_NOTES_CHARS = 1800;

function trimWord(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max - 1);
  const space = cut.lastIndexOf(" ");
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

function cleanInlineMarkdown(text: string): string {
  return text
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/~~([^~]+)~~/g, "$1")
    .replace(/(^|\s)\*([^*]+)\*(?=\s|[.,;:!?)]|$)/g, "$1$2");
}

function releaseNotes(value: unknown): string[] {
  if (typeof value !== "string") return [];
  const stripped = value.replace(/```[\s\S]*?```/g, "").replace(/<!--[\s\S]*?-->/g, "");
  const items: string[] = [];
  for (const raw of stripped.split(/\r?\n/)) {
    const trimmed = raw.trim();
    if (!trimmed || /^[-*_]{3,}$/.test(trimmed) || /^#{1,6}\s+/.test(trimmed) || /^\*{0,2}full changelog\*{0,2}\s*:/i.test(trimmed)) continue;
    const isList = /^(?:[-*+•]|\d+[.)])\s+/.test(trimmed);
    const cleaned = oneLine(
      cleanInlineMarkdown(trimmed.replace(/^(?:[-*+•]|\d+[.)])\s+/, "").replace(/^>\s*/, "").replace(/^\[[ xX]\]\s+/, "")),
      MAX_RELEASE_BULLET_CHARS * 2,
    );
    if (!cleaned) continue;
    if (!isList && /^\s{2,}\S/.test(raw) && items.length) {
      items[items.length - 1] = `${items[items.length - 1]} ${cleaned}`;
    } else {
      items.push(cleaned);
    }
  }
  const lines: string[] = [];
  let total = 0;
  for (const item of items) {
    if (lines.length >= MAX_RELEASE_BULLETS) break;
    const line = `- ${trimWord(item, MAX_RELEASE_BULLET_CHARS)}`;
    if (lines.length && total + line.length + 1 > MAX_RELEASE_NOTES_CHARS) break;
    lines.push(line);
    total += line.length + 1;
  }
  return lines;
}

function updateText(summary: string, labels: string[], url: string, notes: string[] = []): string {
  return [summary, labels.length ? `Labels: ${labels.join(", ")}` : "", ...notes, url].filter(Boolean).join("\n");
}

export function formatGithubEvent(event: string, payload: unknown, repo: string): string | null {
  if (!payload || typeof payload !== "object") return null;
  const data = payload as GithubPayload;
  const action = oneLine(data.action, 32);

  if (event === "discussion") {
    const discussion = data.discussion;
    const number = Number(discussion?.number);
    const verb = Object.hasOwn(DISCUSSION_ACTIONS, action) ? DISCUSSION_ACTIONS[action] : "";
    if (!verb || !Number.isInteger(number) || number <= 0) return null;
    const author = oneLine(discussion?.user?.login, 40) || "someone";
    const title = oneLine(discussion?.title, 200) || "Untitled";
    return updateText(`Discussion #${number} ${verb} by ${author} in ${repo}: ${title}`, [], githubUrl(discussion?.html_url, repo, "discussions", number));
  }

  if (event === "release") {
    const release = data.release;
    const tag = oneLine(release?.tag_name, 80);
    if (action !== "published" || !tag || release?.draft === true) return null;
    const author = oneLine(release?.author?.login, 40) || "someone";
    const name = oneLine(release?.name, 200);
    const url = oneLine(release?.html_url, 300);
    return updateText(`Release ${tag} published by ${author} in ${repo}${name && name !== tag ? `: ${name}` : ""}`, [], /^https:\/\/github\.com\//.test(url) ? url : `https://github.com/${repo}/releases`, releaseNotes(release?.body));
  }

  if (!ISSUE_ACTIONS.includes(action)) return null;

  if (event === "issues") {
    const issue = data.issue;
    const number = Number(issue?.number);
    if (!Number.isInteger(number) || number <= 0) return null;
    const author = oneLine(issue?.user?.login, 40) || "someone";
    const title = oneLine(issue?.title, 200) || "Untitled";
    const summary = `Issue #${number} ${action} by ${author} in ${repo}: ${title}`;
    return updateText(summary, labelsOf(issue), githubUrl(issue?.html_url, repo, "issues", number));
  }

  if (event === "pull_request") {
    const pull = data.pull_request;
    const number = Number(pull?.number);
    if (!Number.isInteger(number) || number <= 0) return null;
    const verb = action === "closed" && (pull?.merged === true || !!pull?.merged_at) ? "merged" : action;
    const author = oneLine(pull?.user?.login, 40) || "someone";
    const title = oneLine(pull?.title, 200) || "Untitled";
    const summary = `Pull request #${number} ${verb} by ${author} in ${repo}: ${title}`;
    return updateText(summary, labelsOf(pull), githubUrl(pull?.html_url, repo, "pull", number));
  }

  return null;
}
