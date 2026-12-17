import { UPDATES_NICK } from "../shared/service-bots.ts";

export type GithubCardKind = "issue" | "pr" | "discussion" | "release";
export type GithubCardTone = "open" | "closed" | "pr-closed" | "merged" | "release";

export type GithubCard = {
  kind: GithubCardKind;
  compact: boolean;
  tone: GithubCardTone;
  pill: string;
  ref: string;
  title: string;
  author: string;
  repo: string;
  verb: string;
  labels: string[];
  notes: string[];
  url: string;
  icon: string;
  linkLabel: string;
};

const OCTICON = {
  issueOpen: '<svg viewBox="0 0 16 16" fill="currentColor"><path d="M8 9.5a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3Z"/><path d="M8 0a8 8 0 1 1 0 16A8 8 0 0 1 8 0ZM1.5 8a6.5 6.5 0 1 0 13 0 6.5 6.5 0 0 0-13 0Z"/></svg>',
  issueClosed: '<svg viewBox="0 0 16 16" fill="currentColor"><path d="M11.28 6.78a.75.75 0 0 0-1.06-1.06L7.25 8.69 5.78 7.22a.75.75 0 0 0-1.06 1.06l2 2a.75.75 0 0 0 1.06 0l3.5-3.5Z"/><path d="M16 8A8 8 0 1 1 0 8a8 8 0 0 1 16 0Zm-1.5 0a6.5 6.5 0 1 0-13 0 6.5 6.5 0 0 0 13 0Z"/></svg>',
  issueReopened: '<svg viewBox="0 0 16 16" fill="currentColor"><path d="M5.029 2.217a6.5 6.5 0 0 1 9.437 5.11.75.75 0 1 0 1.492-.154 8 8 0 0 0-14.315-4.03L.427 1.927A.25.25 0 0 0 0 2.104V5.75A.25.25 0 0 0 .25 6h3.646a.25.25 0 0 0 .177-.427L2.715 4.215a6.491 6.491 0 0 1 2.314-1.998ZM1.262 8.169a.75.75 0 0 0-1.22.658 8.001 8.001 0 0 0 14.315 4.03l1.216 1.216a.25.25 0 0 0 .427-.177V10.25a.25.25 0 0 0-.25-.25h-3.646a.25.25 0 0 0-.177.427l1.358 1.358a6.501 6.501 0 0 1-11.751-3.11.75.75 0 0 0-.272-.506Z"/><path d="M9.06 9.06a1.5 1.5 0 1 1-2.12-2.12 1.5 1.5 0 0 1 2.12 2.12Z"/></svg>',
  prOpen: '<svg viewBox="0 0 16 16" fill="currentColor"><path d="M1.5 3.25a2.25 2.25 0 1 1 3 2.122v5.256a2.251 2.251 0 1 1-1.5 0V5.372A2.25 2.25 0 0 1 1.5 3.25Zm5.677-.177L9.573.677A.25.25 0 0 1 10 .854V2.5h1A2.5 2.5 0 0 1 13.5 5v5.628a2.251 2.251 0 1 1-1.5 0V5a1 1 0 0 0-1-1h-1v1.646a.25.25 0 0 1-.427.177L7.177 3.427a.25.25 0 0 1 0-.354ZM3.75 2.5a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5Zm0 9.5a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5Zm8.25.75a.75.75 0 1 0 1.5 0 .75.75 0 0 0-1.5 0Z"/></svg>',
  prClosed: '<svg viewBox="0 0 16 16" fill="currentColor"><path d="M3.25 1A2.25 2.25 0 0 1 4 5.372v5.256a2.251 2.251 0 1 1-1.5 0V5.372A2.251 2.251 0 0 1 3.25 1Zm9.5 5.5a.75.75 0 0 1 .75.75v3.378a2.251 2.251 0 1 1-1.5 0V7.25a.75.75 0 0 1 .75-.75Zm-2.03-5.273a.75.75 0 0 1 1.06 0l.97.97.97-.97a.748.748 0 0 1 1.265.332.75.75 0 0 1-.205.729l-.97.97.97.97a.751.751 0 0 1-.018 1.042.751.751 0 0 1-1.042.018l-.97-.97-.97.97a.749.749 0 0 1-1.275-.326.749.749 0 0 1 .215-.734l.97-.97-.97-.97a.75.75 0 0 1 0-1.06ZM2.5 3.25a.75.75 0 1 0 1.5 0 .75.75 0 0 0-1.5 0ZM3.25 12a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5Zm9.5 0a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5Z"/></svg>',
  prMerged: '<svg viewBox="0 0 16 16" fill="currentColor"><path d="M5.45 5.154A4.25 4.25 0 0 0 9.25 7.5h1.378a2.251 2.251 0 1 1 0 1.5H9.25A5.734 5.734 0 0 1 5 7.123v3.505a2.25 2.25 0 1 1-1.5 0V5.372a2.25 2.25 0 1 1 1.95-.218ZM4.25 13.5a.75.75 0 1 0 0-1.5.75.75 0 0 0 0 1.5Zm8.5-4.5a.75.75 0 1 0 0-1.5.75.75 0 0 0 0 1.5ZM5 3.25a.75.75 0 1 0 0 .005V3.25Z"/></svg>',
  tag: '<svg viewBox="0 0 16 16" fill="currentColor"><path d="M1 7.775V2.75C1 1.784 1.784 1 2.75 1h5.025c.464 0 .91.184 1.238.513l6.25 6.25a1.75 1.75 0 0 1 0 2.474l-5.026 5.026a1.75 1.75 0 0 1-2.474 0l-6.25-6.25A1.752 1.752 0 0 1 1 7.775Zm1.5 0c0 .066.026.13.073.177l6.25 6.25a.25.25 0 0 0 .354 0l5.025-5.025a.25.25 0 0 0 0-.354l-6.25-6.25a.25.25 0 0 0-.177-.073H2.75a.25.25 0 0 0-.25.25ZM6 5a1 1 0 1 1 0 2 1 1 0 0 1 0-2Z"/></svg>',
  discussion: '<svg viewBox="0 0 16 16" fill="currentColor"><path d="M1.75 1h8.5c.966 0 1.75.784 1.75 1.75v5.5A1.75 1.75 0 0 1 10.25 10H7.061l-2.574 2.573A1.458 1.458 0 0 1 2 11.543V10h-.25A1.75 1.75 0 0 1 0 8.25v-5.5C0 1.784.784 1 1.75 1ZM1.5 2.75v5.5c0 .138.112.25.25.25h1a.75.75 0 0 1 .75.75v2.19l2.72-2.72a.749.749 0 0 1 .53-.22h3.5a.25.25 0 0 0 .25-.25v-5.5a.25.25 0 0 0-.25-.25h-8.5a.25.25 0 0 0-.25.25Zm13 2a.25.25 0 0 0-.25-.25h-.5a.75.75 0 0 1 0-1.5h.5c.966 0 1.75.784 1.75 1.75v5.5A1.75 1.75 0 0 1 14.25 12H14v1.543a1.458 1.458 0 0 1-2.487 1.03L9.22 12.28a.749.749 0 0 1 .326-1.275.749.749 0 0 1 .734.215l2.22 2.22v-2.19a.75.75 0 0 1 .75-.75h1a.25.25 0 0 0 .25-.25Z"/></svg>',
};

const REPO = "([A-Za-z0-9][A-Za-z0-9-]{0,38}/[A-Za-z0-9._-]{1,100})";
const AUTHOR = "([^\\s]{1,40})";
const ITEM_LINE = new RegExp(`^(Issue|Pull request|Discussion) #(\\d+) (opened|reopened|closed|merged|answered) by ${AUTHOR} in ${REPO}: (.{1,200})$`);
const RELEASE_LINE = new RegExp(`^Release ([^\\s]{1,80}) published by ${AUTHOR} in ${REPO}(?:: (.{1,200}))?$`);
const GITHUB_URL = /^https:\/\/github\.com\/\S+$/;

function itemVisual(kind: "issue" | "pr" | "discussion", action: string): { tone: GithubCardTone; pill: string; icon: string } {
  if (kind === "pr") {
    if (action === "merged") return { tone: "merged", pill: "Merged", icon: OCTICON.prMerged };
    if (action === "closed") return { tone: "pr-closed", pill: "Closed", icon: OCTICON.prClosed };
    return { tone: "open", pill: action === "reopened" ? "Reopened" : "Open", icon: OCTICON.prOpen };
  }
  if (kind === "discussion") {
    if (action === "answered") return { tone: "open", pill: "Answered", icon: OCTICON.discussion };
    if (action === "closed") return { tone: "closed", pill: "Closed", icon: OCTICON.discussion };
    return { tone: "open", pill: action === "reopened" ? "Reopened" : "Open", icon: OCTICON.discussion };
  }
  if (action === "closed") return { tone: "closed", pill: "Closed", icon: OCTICON.issueClosed };
  if (action === "reopened") return { tone: "open", pill: "Reopened", icon: OCTICON.issueReopened };
  return { tone: "open", pill: "Open", icon: OCTICON.issueOpen };
}

export function githubEventCard(message: { authorNick: string; text: string }): GithubCard | null {
  if (message.authorNick.toLowerCase() !== UPDATES_NICK) return null;
  const lines = message.text.split("\n").map((line) => line.trim()).filter(Boolean);
  if (lines.length < 2 || lines.length > 20) return null;
  const head = lines[0]!;
  const url = lines.at(-1)!;
  if (!GITHUB_URL.test(url)) return null;

  let labels: string[] = [];
  const notes: string[] = [];
  for (const middle of lines.slice(1, -1)) {
    if (middle.startsWith("Labels: ")) {
      labels = middle.slice(8).split(",").map((item) => item.trim()).filter(Boolean).slice(0, 6);
    } else if (middle.startsWith("Notes: ")) {
      const note = middle.slice(7).trim();
      if (note) notes.push(note);
    } else if (middle.startsWith("- ")) {
      const note = middle.slice(2).trim();
      if (note) notes.push(note);
    } else {
      return null;
    }
  }

  const release = RELEASE_LINE.exec(head);
  if (release) {
    const [, tag, author, repo, name] = release as unknown as [string, string, string, string, string | undefined];
    return {
      kind: "release",
      compact: false,
      tone: "release",
      pill: "Release",
      ref: tag,
      title: name || tag,
      author,
      repo,
      verb: "Published",
      labels: [],
      notes,
      url,
      icon: OCTICON.tag,
      linkLabel: "View release",
    };
  }

  const item = ITEM_LINE.exec(head);
  if (!item || lines.length > 4) return null;
  const [, rawKind, number, action, author, repo, title] = item as unknown as [string, string, string, string, string, string, string];
  const kind: "issue" | "pr" | "discussion" = rawKind === "Pull request" ? "pr" : rawKind === "Discussion" ? "discussion" : "issue";
  const { tone, pill, icon } = itemVisual(kind, action);
  return {
    kind,
    compact: true,
    tone,
    pill,
    ref: `#${number}`,
    title,
    author,
    repo,
    verb: action[0]!.toUpperCase() + action.slice(1),
    labels,
    notes: [],
    url,
    icon,
    linkLabel: "GitHub",
  };
}

export function githubCardSuperseded(
  message: { id: string; authorNick: string; text: string },
  messages: readonly { id: string; authorNick: string; text: string }[],
): boolean {
  const card = githubEventCard(message);
  if (!card || card.kind === "release") return false;
  const at = messages.findIndex((item) => item.id === message.id);
  if (at < 0) return false;
  const repo = card.repo.toLowerCase();
  for (let index = at + 1; index < messages.length; index++) {
    const later = githubEventCard(messages[index]!);
    if (later && later.kind === card.kind && later.ref === card.ref && later.repo.toLowerCase() === repo) return true;
  }
  return false;
}

export function isLatestReleaseCard(
  message: { id: string; authorNick: string; text: string },
  messages: readonly { id: string; authorNick: string; text: string; deleted?: boolean }[],
): boolean {
  for (let index = messages.length - 1; index >= 0; index--) {
    const entry = messages[index]!;
    if (entry.deleted) continue;
    const card = githubEventCard(entry);
    if (card?.kind === "release") return entry.id === message.id;
  }
  return false;
}
