import { describe, expect, test } from "bun:test";
import { githubCardSuperseded, githubEventCard } from "../client/github-card.ts";

process.env.DB_PATH = ":memory:";
const { formatGithubEvent } = await import("../src/github-projects.ts");

const updates = (text: string) => ({ authorNick: "updates", text });

describe("githubEventCard", () => {
  test("renders compact cards for issues, pull requests, and discussions", () => {
    const issueText = formatGithubEvent("issues", {
      action: "opened",
      issue: { number: 412, title: "Fix reconnect backoff", user: { login: "ada" }, labels: [{ name: "bug" }, { name: "pwa" }], html_url: "https://github.com/bitbonsai/slirc/issues/412" },
    }, "bitbonsai/slirc")!;
    const issue = githubEventCard(updates(issueText));
    expect(issue).toMatchObject({ kind: "issue", compact: true, tone: "open", pill: "Open", ref: "#412", title: "Fix reconnect backoff", author: "ada", repo: "bitbonsai/slirc", labels: ["bug", "pwa"], url: "https://github.com/bitbonsai/slirc/issues/412" });

    const closedIssue = githubEventCard(updates(formatGithubEvent("issues", {
      action: "closed",
      issue: { number: 398, title: "BOM export", user: { login: "mwolff" } },
    }, "bitbonsai/slirc")!));
    expect(closedIssue).toMatchObject({ kind: "issue", compact: true, tone: "closed", pill: "Closed", ref: "#398" });

    const mergedPr = githubEventCard(updates(formatGithubEvent("pull_request", {
      action: "closed",
      pull_request: { number: 415, title: "Queue drain", merged: true, user: { login: "mwolff" } },
    }, "bitbonsai/slirc")!));
    expect(mergedPr).toMatchObject({ kind: "pr", compact: true, tone: "merged", pill: "Merged", ref: "#415" });

    const closedPr = githubEventCard(updates(formatGithubEvent("pull_request", {
      action: "closed",
      pull_request: { number: 409, title: "WIP", merged: false, user: { login: "lewis" } },
    }, "bitbonsai/slirc")!));
    expect(closedPr).toMatchObject({ kind: "pr", compact: true, tone: "pr-closed", pill: "Closed", ref: "#409" });

    const discussion = githubEventCard(updates(formatGithubEvent("discussion", {
      action: "answered",
      discussion: { number: 12, title: "Self-host on ARM", user: { login: "ada" } },
    }, "bitbonsai/slirc")!));
    expect(discussion).toMatchObject({ kind: "discussion", compact: true, tone: "open", pill: "Answered", ref: "#12" });
  });

  test("renders featured card for releases with and without notes", () => {
    const withNotes = formatGithubEvent("release", {
      action: "published",
      release: { tag_name: "v1.8.0", name: "Discord import", body: "## Highlights\n- Import **Discord** JSON with `slirc import-discord`", author: { login: "mwolff" }, html_url: "https://github.com/bitbonsai/slirc/releases/tag/v1.8.0" },
    }, "bitbonsai/slirc")!;
    expect(withNotes).toContain("Notes: Highlights Import Discord JSON with slirc import-discord");
    const card = githubEventCard(updates(withNotes));
    expect(card).toMatchObject({ kind: "release", compact: false, tone: "release", pill: "Release", ref: "v1.8.0", title: "Discord import", author: "mwolff", repo: "bitbonsai/slirc", notes: "Highlights Import Discord JSON with slirc import-discord", linkLabel: "View release" });

    const tagOnly = formatGithubEvent("release", {
      action: "published",
      release: { tag_name: "v1.8.1", name: "v1.8.1", author: { login: "mwolff" } },
    }, "bitbonsai/slirc")!;
    const card2 = githubEventCard(updates(tagOnly));
    expect(card2).toMatchObject({ kind: "release", compact: false, ref: "v1.8.1", title: "v1.8.1", notes: "" });
  });

  test("refuses non-updates authors and malformed text", () => {
    const validText = formatGithubEvent("issues", {
      action: "opened",
      issue: { number: 1, title: "Real", user: { login: "ada" } },
    }, "bitbonsai/slirc")!;
    expect(githubEventCard({ authorNick: "ada", text: validText })).toBeNull();
    expect(githubEventCard(updates("hello world"))).toBeNull();
    expect(githubEventCard(updates("Issue #1 opened by ada in bitbonsai/slirc: Hi\nhttps://evil.example/issues/1"))).toBeNull();
    expect(githubEventCard(updates("Issue #1 opened by ada in bitbonsai/slirc: Hi\nUnexpected line\nhttps://github.com/bitbonsai/slirc/issues/1"))).toBeNull();
  });

  test("supersedes earlier issue/PR cards when a newer state for the same item arrives", () => {
    const open12 = { id: "m1", authorNick: "updates", text: formatGithubEvent("issues", { action: "opened", issue: { number: 12, title: "Small welcome", user: { login: "bitbonsai" } } }, "bitbonsai/myarc")! };
    const open14 = { id: "m2", authorNick: "updates", text: formatGithubEvent("issues", { action: "opened", issue: { number: 14, title: "Dia importer", user: { login: "bitbonsai" } } }, "bitbonsai/myarc")! };
    const closed12 = { id: "m3", authorNick: "updates", text: formatGithubEvent("issues", { action: "closed", issue: { number: 12, title: "Small welcome", user: { login: "bitbonsai" } } }, "bitbonsai/myarc")! };
    const list = [open12, open14, closed12];
    expect(githubCardSuperseded(open12, list)).toBe(true);
    expect(githubCardSuperseded(open14, list)).toBe(false);
    expect(githubCardSuperseded(closed12, list)).toBe(false);

    const rel1 = { id: "r1", authorNick: "updates", text: formatGithubEvent("release", { action: "published", release: { tag_name: "v1.0.0", author: { login: "bitbonsai" } } }, "bitbonsai/myarc")! };
    const rel2 = { id: "r2", authorNick: "updates", text: formatGithubEvent("release", { action: "published", release: { tag_name: "v1.0.0", author: { login: "bitbonsai" } } }, "bitbonsai/myarc")! };
    expect(githubCardSuperseded(rel1, [rel1, rel2])).toBe(false);
  });
});
