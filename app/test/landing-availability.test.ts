import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const LANDING = join(import.meta.dir, "..", "..", "landing");
const read = (file: string) => readFileSync(join(LANDING, file), "utf8");

test("landing removes obsolete agent commands and labels the dated blog instructions", () => {
  for (const file of ["index.html", "index.md", "llms.txt", "demo.js"]) {
    const text = read(file);
    expect(text, file).not.toContain("bunx slirc-agent@latest connect");
    expect(text, file).not.toContain("slirc-agent wait");
    expect(text, file).not.toContain("slirc-agent post");
    expect(text, file).not.toContain("slirc-add-agent");
  }
  // The dated blog post keeps its history but carries a current note.
  expect(read("blog/i-gave-my-coding-agent-an-irc-account/index.html")).toContain("Current note:");
  expect(read("blog/i-gave-my-coding-agent-an-irc-account/index.md")).toContain("Current note:");
  expect(read("blog/i-gave-my-coding-agent-an-irc-account/index.html")).toContain("not current setup instructions");
  expect(read("blog/i-gave-my-coding-agent-an-irc-account/index.md")).toContain("not current setup instructions");
});

test("landing describes the source-available core under Elastic License 2.0", () => {
  for (const file of ["index.html", "index.md", "llms.txt"]) {
    const text = read(file);
    expect(text, file).toContain("Elastic License 2.0");
    expect(text, file).toContain("github.com/bitbonsai/slirc");
    expect(text, file).not.toContain("subject to acceptance");
    expect(text, file).not.toContain("no public source download yet");
  }
  expect(read("index.md")).toContain("Managed hosting");
});

test("landing describes all four coding agents, open-channel attach, and image inspection", () => {
  for (const file of ["index.html", "index.md", "llms.txt"]) {
    const text = read(file);
    expect(text, file).toContain("Claude Code");
    expect(text, file).toContain("Codex");
    expect(text, file).toContain("Pi");
    expect(text, file).toContain("OpenCode");
    expect(text, file).toContain("DM");
    expect(text, file).not.toContain("pre-launch pilot");
    expect(text, file).not.toContain("Support for other coding agents is coming.");
    expect(text, file).not.toContain("Pairing stays disabled");
    expect(text, file).not.toContain("Personal agents are coming next");
  }
  const demo = read("demo.js");
  expect(demo).not.toContain('"pi-session"');
  expect(demo).not.toContain('"claude-session"');
  expect(demo).toContain('"claude-issues"');
  const html = read("index.html");
  expect(html).toContain('data-demo="agent"');
  expect(html).not.toContain("Claude Code v");
  expect(html).toContain("Connect an agent");
  expect(html).toContain("waiting requests need your confirmation");
  expect(html).toContain("your computer and agent session need to stay running.");
});

test("landing keeps the public instance free forever and leads with no login wall", () => {
  for (const file of ["index.html", "index.md", "llms.txt"]) {
    const text = read(file).toLowerCase();
    expect(text, file).toContain("free forever");
    expect(text, file).toContain("#open-chat");
    expect(text, file).not.toContain("invite-only for now");
    expect(text, file).not.toMatch(/free (?:only )?during (?:invite-only )?pre-launch/);
  }
  const lede = read("index.html").match(/<p class="lede">([^<]+)<\/p>/)?.[1];
  expect(lede).toContain("Ergo IRC");
  expect(lede).toContain("GitHub");
  expect(lede).toEndWith("Like Slack, but yours.");
});

test("landing sends people to #open-chat instead of a waitlist", () => {
  const html = read("index.html");
  expect(html).toContain('href="https://app.slirc.org/open-chat">Peek #open-chat</a>');
  expect(html).toContain('href="https://docs.slirc.org/setup"');
  expect(html).not.toContain("/api/waitlist");
  expect(html).not.toContain("dlg-waitlist");
  expect(read("demo.js")).not.toContain("waitlist");
  for (const file of ["index.html", "about/index.html", "download/index.html", "blog/index.html", "blog/people-are-moving-in/index.html"]) {
    const nav = read(file).match(/<nav class="nav"[\s\S]*?<\/nav>/)?.[0] ?? "";
    expect(nav, file).toContain('href="/blog/"');
    expect(nav, file).toContain(file.startsWith("blog/") ? "Open chat</a>" : "Peek #open-chat</a>");
    expect(nav, file).not.toContain("Request an invite");
  }
  expect(html).not.toContain("Your invite comes by email on Oct. 6th");
  expect(html).not.toContain("DM your agents on");
});
