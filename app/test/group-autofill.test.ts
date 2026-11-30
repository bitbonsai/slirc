import "./fixture.ts";

import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, mock, test } from "bun:test";

// Creating and editing a group from its GitHub repository: what GitHub fills, what it never
// touches, the one description field, and the rule for typed web addresses. GitHub is a fake.

// A database from before a group had one description: readme_intro beside description. It is on
// disk and filled in before the app opens it, so the app's own start-up does the joining.
const work = mkdtempSync(join(tmpdir(), "slirc-autofill-test-"));
process.env.DB_PATH = join(work, "chat.sqlite");
{
  const old = new Database(process.env.DB_PATH, { create: true });
  old.exec(`CREATE TABLE channel_groups (slug TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', repo_full_name TEXT NOT NULL DEFAULT '',
    icon_url TEXT NOT NULL DEFAULT '', readme_intro TEXT NOT NULL DEFAULT '', github_owner_id TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'pending',
    sort_order INTEGER NOT NULL DEFAULT 0, created_by TEXT NOT NULL, created_at INTEGER NOT NULL)`);
  const add = old.query("INSERT INTO channel_groups (slug, name, description, readme_intro, status, created_by, created_at) VALUES (?, ?, ?, ?, 'active', 'x', 1)");
  add.run("onlyintro", "Only intro", "", "Read from the README.");
  add.run("both", "Both", "The admin's own words.", "Read from the README, and different.");
  add.run("onlydesc", "Only description", "Just a description.", "");
  add.run("neither", "Neither", "", "");
  add.run("longintro", "Long intro", "", `${"word ".repeat(80)}end`);
  old.close();
}

const grants = await import("../src/grants.ts");
mock.module("../src/grants.ts", () => ({ ...grants, createChannel: async () => {}, setChannelTopic: async () => {} }));
const adminOps = await import("../src/admin-ops.ts");
mock.module("../src/admin-ops.ts", () => ({ ...adminOps, opAdmins: async () => {} }));

process.env.IRC_CHANNEL = "#lobby";
const { db } = await import("../src/db.ts");
const { app } = await import("../src/server.ts");
const groups = await import("../src/channel-groups.ts");
const { readmeFirstParagraph, repoFacts } = await import("../src/github-app.ts");
const { repoDetails } = await import("../src/group-autofill.ts");
const routes = await import("../src/routes/channel-groups.ts");
const { readPlan } = await import("../src/group-import-plan.ts");
const { ZipReader } = await import("../src/zip-reader.ts");
const { ZipWriter } = await import("../src/zip-writer.ts");

// What the start-up did with the old rows, read before any test changes them.
const migrated = Object.fromEntries(["onlyintro", "both", "onlydesc", "neither", "longintro"].map((slug) => [slug, groups.channelGroup(slug)!.description]));
const oldIntroColumn = (db.query("SELECT readme_intro FROM channel_groups WHERE slug = 'both'").get() as { readme_intro: string }).readme_intro;

const sha = (value: string) => createHash("sha256").update(value).digest("hex");
db.query("INSERT OR IGNORE INTO accounts (nick, email, role, kind, verified_at, created_at) VALUES ('ada', 'ada@example.com', 'member', 'human', 1, 1)").run();
db.query("INSERT OR IGNORE INTO sessions (token_hash, nick, created_at) VALUES (?, 'bitbonsai', ?)").run(sha("admin-session"), Date.now());
db.query("INSERT OR IGNORE INTO sessions (token_hash, nick, created_at) VALUES (?, 'ada', ?)").run(sha("ada-session"), Date.now());
const headers = { Cookie: "slirc_session=admin-session", Origin: "https://app.example.test", "Content-Type": "application/json", "X-Slirc-Admin": "1" };
const call = (method: string, path: string, body: unknown = {}) => app.request(path, { method, headers, body: JSON.stringify(body) });
const create = async (body: Record<string, unknown>) => { const response = await call("POST", "/api/admin/groups", body); return { status: response.status, body: await response.json() as any }; };
const row = (slug: string) => db.query("SELECT name, description, repo_full_name AS repo, website FROM channel_groups WHERE slug = ?").get(slug) as { name: string; description: string; repo: string; website: string } | null;

// GitHub's side: the repository, its README, and whether it answers at all.
type Fake = { repo: Record<string, unknown> | null; readme: string | null; down: boolean };
let fake: Fake;
const asked: string[] = [];
const github = (async (url: string, init: RequestInit) => {
  asked.push(url.replace("https://api.github.com", ""));
  expect((init.headers as Record<string, string>).Authorization).toBeUndefined();
  expect(init.redirect).toBe("manual");
  if (fake.down) throw new Error("offline");
  if (url.endsWith("/readme")) return fake.readme === null ? Response.json({ message: "Not Found" }, { status: 404 }) : new Response(fake.readme);
  return fake.repo ? Response.json(fake.repo) : Response.json({ message: "Not Found" }, { status: 404 });
}) as never;
const README = "<h1 align=\"center\">MCPVault</h1>\n\n[![CI](https://b.example/ci.svg)](https://ci.example)\n\n# MCPVault\n\nA **vault** for your [MCP](https://mcp.example) servers, with <b>keys</b> kept safe.\n\n## Install\n\nRun it.";

beforeEach(() => {
  routes.setGroupGithubFetch(github);
  routes.setGroupIconRefresher(async () => false);
  routes.setGroupReadmeRefresher(async () => false);
  asked.length = 0;
  fake = { repo: { name: "MCPVault", full_name: "bitbonsai/MCPVault", description: "Keep your MCP servers' keys in one place", homepage: "mcpvault.org" }, readme: README, down: false };
  db.exec("DELETE FROM channel_group_members; DELETE FROM channel_groups; DELETE FROM channels; DELETE FROM channel_members");
});

describe("web addresses", () => {
  test("a bare address gets https://, and http:// is saved as https://", () => {
    for (const [typed, saved] of [
      ["mcpvault.org", "https://mcpvault.org"], ["www.mcpvault.org/docs", "https://www.mcpvault.org/docs"], ["  mcpvault.org  ", "https://mcpvault.org"],
      ["https://mcpvault.org", "https://mcpvault.org"], ["https://mcpvault.org/", "https://mcpvault.org"], ["HTTPS://MCPVault.org/Docs?a=1#top", "https://mcpvault.org/Docs?a=1#top"],
      ["http://mcpvault.org/x", "https://mcpvault.org/x"], ["mcpvault.org:8443/admin", "https://mcpvault.org:8443/admin"], ["sub.domain.example.co.uk/a/b", "https://sub.domain.example.co.uk/a/b"],
      ["https://github.com/o/r/issues", "https://github.com/o/r/issues"], ["", ""], ["   ", ""],
    ] as const) expect(groups.cleanLink(typed)).toBe(saved);
    expect(groups.cleanLink(undefined)).toBe("");
    expect(groups.cleanLink(null)).toBe("");
  });

  test("everything that is not a plain web address is refused", () => {
    for (const bad of [
      "javascript:alert(1)", "JavaScript:alert(1)", "javascript://mcpvault.org/%0aalert(1)", "data:text/html,<b>x</b>", "vbscript:msgbox(1)", "file:///etc/passwd", "mailto:a@b.example",
      "ftp://mcpvault.org", "ws://mcpvault.org", "tel:+123", "about:blank", "blob:https://x.example/1",
      "mcp vault.org", "mcpvault.org/a b", "mcpvault.org\nevil", "mcp\tvault.org", "https://mcp\x00vault.org",
      "mcpvault", "localhost", "localhost:3000", "user@mcpvault.org", "user:pw@mcpvault.org", "https://user:pw@mcpvault.org/",
      "127.0.0.1", "https://10.0.0.5/admin", "[::1]", "//mcpvault.org", "/docs", "mcpvault.org\\evil", ".org", "mcpvault.", "-bad.example", "https://", "https:mcpvault.org",
      `${"x".repeat(200)}.example`, 7, {}, [],
    ]) expect(groups.cleanLink(bad)).toBeNull();
  });

  test("the website and a channel's link both use it", async () => {
    expect((await create({ name: "Halloy", slug: "halloy", website: "www.halloy.example/docs" })).body.group.website).toBe("https://www.halloy.example/docs");
    expect(((await (await call("PATCH", "/api/admin/groups/halloy", { website: "http://halloy.example" })).json()) as any).group.website).toBe("https://halloy.example");
    const link = await call("PATCH", "/api/admin/groups/halloy/channels/halloy-general", { heading: "Docs", link: "halloy.example/guide" });
    expect(((await link.json()) as any).group.channels[0]).toMatchObject({ heading: "Docs", link: "https://halloy.example/guide" });
    for (const bad of ["javascript:alert(1)", "data:text/html,x", "halloy", "user@halloy.example", "a b.example"]) {
      const refused = await call("PATCH", "/api/admin/groups/halloy", { website: bad });
      expect([refused.status, ((await refused.json()) as any).error]).toEqual([400, "Use a website address like example.com. Only web addresses can be saved."]);
      expect((await call("PATCH", "/api/admin/groups/halloy/channels/halloy-general", { heading: "Docs", link: bad })).status).toBe(400);
      expect((await create({ name: "Other", slug: "other", website: bad })).status).toBe(400);
    }
    expect(row("halloy")!.website).toBe("https://halloy.example");
    expect(row("other")).toBeNull();
  });
});

describe("a new group from a GitHub link", () => {
  test("only the link: name, short name, description and website come from the repository", async () => {
    const made = await create({ repo: "https://github.com/bitbonsai/MCPVault" });
    expect(made.status).toBe(201);
    expect(made.body.group).toMatchObject({ slug: "mcpvault", name: "MCPVault", description: "Keep your MCP servers' keys in one place", repo: "bitbonsai/MCPVault", website: "https://mcpvault.org", status: "active" });
    expect(made.body.group.channels.map((channel: any) => channel.channel)).toEqual(["#mcpvault-general", "#mcpvault-feedback", "#mcpvault-issues", "#mcpvault-prs", "#mcpvault-discussions"]);
    // One question to GitHub: the repository had a description, so its README was not needed.
    expect(asked).toEqual(["/repos/bitbonsai/MCPVault"]);
  });

  test("what the admin typed wins, field by field", async () => {
    const made = await create({ repo: "bitbonsai/MCPVault", name: "The Vault", slug: "vault", description: "My words", website: "vault.example" });
    expect(made.body.group).toMatchObject({ slug: "vault", name: "The Vault", description: "My words", website: "https://vault.example" });
    // Nothing was blank, so GitHub was not asked.
    expect(asked).toEqual([]);
    const partly = await create({ repo: "bitbonsai/MCPVault", slug: "mv", description: "Typed" });
    expect(partly.body.group).toMatchObject({ slug: "mv", name: "MCPVault", description: "Typed", website: "https://mcpvault.org" });
  });

  test("no description on the repository: the README's first paragraph, as plain text", async () => {
    fake.repo = { ...fake.repo!, description: null };
    const made = await create({ repo: "bitbonsai/MCPVault" });
    expect(made.body.group.description).toBe("A vault for your MCP servers, with keys kept safe.");
    expect(asked).toEqual(["/repos/bitbonsai/MCPVault", "/repos/bitbonsai/MCPVault/readme"]);
    expect(readmeFirstParagraph("# Title\n\nShort.\n\n![shot](a.png)\n\nTitle\n=====\n\n```sh\nnot this paragraph at all, it is code\n```\n\nThe real first paragraph of words.")).toBe("The real first paragraph of words.");
    expect(readmeFirstParagraph("# Only a title")).toBe("");
  });

  test("what GitHub says is cleaned like anything typed", async () => {
    fake.repo = { name: "MCPVault", description: `  A <b>bold</b>\x00 claim\nacross lines ${"x".repeat(300)}`, homepage: "javascript:alert(1)" };
    const made = await create({ repo: "bitbonsai/MCPVault" });
    const { description, website } = made.body.group;
    expect(description.startsWith("A <b>bold</b> claim across lines x")).toBe(true);
    expect(description).toHaveLength(200);
    expect(description).not.toMatch(/[\x00-\x1f]/);
    expect(website).toBe("");
    for (const homepage of ["data:text/html,x", "file:///etc/passwd", "localhost:3000", "user:pw@mcpvault.org", "not a site", 7, null]) {
      expect((await repoDetails("bitbonsai/MCPVault", { github: (async () => Response.json({ name: "MCPVault", homepage })) as never }))!.website).toBe("");
    }
    // A name GitHub returns is used only if it is this repository's name.
    expect((await repoFacts("bitbonsai/MCPVault", (async () => Response.json({ name: "../../evil" })) as never))!.name).toBe("MCPVault");
  });

  test("a short name that can't be made from the repository, or is taken, is asked for and never invented", async () => {
    for (const [name, reason] of [["an-awesome-toolkit-for-everything", "can't be used as a short name"], ["g", "can't be used as a short name"], ["dm", "can't be used as a short name"], ["___", "can't be used as a short name"]] as const) {
      fake.repo = { ...fake.repo!, name };
      const refused = await create({ repo: `bitbonsai/${name}` });
      expect(refused.status).toBe(400);
      expect(refused.body.error).toContain(reason);
      expect(refused.body.error).toContain("Type a Short name");
    }
    fake.repo = { ...fake.repo!, name: "My.Cool_Repo" };
    expect((await create({ repo: "bitbonsai/My.Cool_Repo" })).body.group.slug).toBe("my-cool-repo");

    fake.repo = { ...fake.repo!, name: "MCPVault" };
    expect((await create({ repo: "bitbonsai/MCPVault" })).status).toBe(201);
    const taken = await create({ repo: "someone/MCPVault" });
    expect([taken.status, taken.body.error]).toEqual([409, "The short name mcpvault is taken. Type another Short name."]);
    expect(groups.channelGroups().map((group) => group.slug).sort()).toEqual(["mcpvault", "my-cool-repo"]);
    // Typing one is all it takes.
    expect((await create({ repo: "someone/MCPVault", slug: "vault2" })).body.group).toMatchObject({ slug: "vault2", name: "MCPVault" });
  });

  test("GitHub down or repository not found: names missing is an error, names given still makes the group", async () => {
    for (const change of [(f: Fake) => { f.down = true; }, (f: Fake) => { f.repo = null; }]) {
      change(fake);
      for (const body of [{ repo: "bitbonsai/MCPVault" }, { repo: "bitbonsai/MCPVault", name: "MCPVault" }, { repo: "bitbonsai/MCPVault", slug: "mcpvault" }]) {
        const refused = await create(body);
        expect(refused.status).toBe(502);
        expect(refused.body.error).toBe("GitHub could not be reached for bitbonsai/MCPVault, or it is not a public repository. Type a Name and a Short name to create the group anyway.");
      }
      expect(groups.channelGroups()).toEqual([]);
    }
    fake.down = true;
    const made = await create({ repo: "bitbonsai/MCPVault", name: "MCPVault", slug: "mcpvault" });
    expect(made.status).toBe(201);
    expect(made.body.group).toMatchObject({ slug: "mcpvault", name: "MCPVault", description: "", website: "", repo: "bitbonsai/MCPVault" });
  });

  test("a group without a repository needs its two names and asks GitHub nothing", async () => {
    expect((await create({ name: "Lobby talk", slug: "talk", description: "Just us" })).body.group).toMatchObject({ slug: "talk", name: "Lobby talk", repo: "", description: "Just us", website: "" });
    for (const body of [{}, { name: "No short name" }, { slug: "noname" }, { name: "  ", slug: "  " }, { repo: "not a repository" }, { name: "x", slug: "Bad Slug!" }]) expect((await create(body)).status).toBe(400);
    expect(asked).toEqual([]);
    expect(groups.channelGroups().map((group) => group.slug)).toEqual(["talk"]);
    expect((await app.request("/api/admin/groups", { method: "POST", headers: { ...headers, Cookie: "slirc_session=ada-session" }, body: JSON.stringify({ repo: "bitbonsai/MCPVault" }) })).status).toBe(403);
    expect(asked).toEqual([]);
  });
});

describe("editing and refreshing", () => {
  const settle = () => new Promise((resolve) => setTimeout(resolve, 10));

  test("saving an edit never asks GitHub, so a field cleared on purpose stays cleared", async () => {
    await create({ repo: "bitbonsai/MCPVault" });
    asked.length = 0;
    expect((await call("PATCH", "/api/admin/groups/mcpvault", { name: "MCP Vault", description: "", website: "" })).status).toBe(200);
    await settle();
    expect(row("mcpvault")).toMatchObject({ name: "MCP Vault", description: "", website: "" });
    expect(asked).toEqual([]);
  });

  test("Refresh README fills what is blank and leaves what an admin wrote", async () => {
    await create({ repo: "bitbonsai/MCPVault", description: "My words" });
    await call("PATCH", "/api/admin/groups/mcpvault", { website: "" });
    fake.repo = { ...fake.repo!, description: "GitHub's words", homepage: "https://new.example" };
    const refreshed = await call("POST", "/api/admin/groups/mcpvault/readme");
    expect(((await refreshed.json()) as any).group).toMatchObject({ description: "My words", website: "https://new.example" });

    await call("PATCH", "/api/admin/groups/mcpvault", { description: "", website: "mine.example" });
    await call("POST", "/api/admin/groups/mcpvault/readme");
    expect(row("mcpvault")).toMatchObject({ description: "GitHub's words", website: "https://mine.example" });
    // Nothing blank: GitHub is not asked again.
    asked.length = 0;
    await call("POST", "/api/admin/groups/mcpvault/readme");
    expect(asked).toEqual([]);
    // GitHub down: nothing changes and nothing fails.
    await call("PATCH", "/api/admin/groups/mcpvault", { description: "" });
    fake.down = true;
    expect((await call("POST", "/api/admin/groups/mcpvault/readme")).status).toBe(200);
    expect(row("mcpvault")!.description).toBe("");
  });

  test("changing the repository fills blanks from the new one, and only blanks", async () => {
    await create({ name: "Vault", slug: "vault" });
    expect((await call("PATCH", "/api/admin/groups/vault", { repo: "github.com/bitbonsai/MCPVault", description: "Kept" })).status).toBe(200);
    await settle();
    expect(row("vault")).toMatchObject({ name: "Vault", repo: "bitbonsai/MCPVault", description: "Kept", website: "https://mcpvault.org" });
  });
});

describe("one description", () => {
  test("old data: the intro becomes the description only where there was none", () => {
    expect(migrated).toEqual({
      onlyintro: "Read from the README.", both: "The admin's own words.", onlydesc: "Just a description.", neither: "",
      longintro: `${"word ".repeat(39)}word…`,
    });
    expect(migrated.longintro).toHaveLength(200);
    // The old column is still there, untouched, and nothing reads it.
    expect(oldIntroColumn).toBe("Read from the README, and different.");
  });

  test("an export from before the change still imports, with its one text", async () => {
    const plan = async (group: Record<string, unknown>) => {
      const path = join(work, `old-${Math.random().toString(16).slice(2)}.zip`);
      const zip = new ZipWriter(Bun.file(path).writer());
      await zip.file("channels/halloy-general.jsonl", "");
      await zip.file("manifest.json", JSON.stringify({ format: "slirc-group-export", version: 1, group: { slug: "halloy", name: "Halloy", ...group }, channels: [{ channel: "#halloy-general", name: "general", file: "channels/halloy-general.jsonl" }], threads: [] }));
      await zip.finish();
      const reader = await ZipReader.open(path);
      try { return (await readPlan(reader)).group; } finally { await reader.close(); }
    };
    expect(await plan({ description: "", readmeIntro: "From the old intro." })).toMatchObject({ description: "From the old intro.", website: "" });
    expect(await plan({ description: "The description.", readmeIntro: "An intro that differs." })).toMatchObject({ description: "The description." });
    expect(await plan({ description: "New export.", readmeIntro: "", website: "https://halloy.example" })).toMatchObject({ description: "New export.", website: "https://halloy.example" });
    expect(await plan({ website: "javascript:alert(1)" })).toMatchObject({ description: "", website: "" });
  });

  test("the forms show one Description, repository first, with the hint", async () => {
    const shell = await Bun.file(new URL("../public/index.html", import.meta.url)).text();
    const start = shell.indexOf('x-on:submit.prevent="adminStatus.groups.create()"');
    const form = shell.slice(start, shell.indexOf("</form>", start));
    expect(form.indexOf("GitHub repository")).toBeLessThan(form.indexOf(">Name<"));
    expect(form).toContain("Paste a GitHub link and leave the rest blank.");
    expect(form).toContain(':disabled="!!adminStatus.groups.busy || !adminStatus.groups.canCreate()"');
    const editStart = shell.indexOf('x-on:submit.prevent="adminStatus.groups.saveEdit(group)"');
    const edit = shell.slice(editStart, shell.indexOf("</form>", editStart));
    expect(edit.match(/<label>Description</g)).toHaveLength(1);
    expect(edit).not.toContain(">Intro<");
    expect(shell).not.toContain("peekGroup.intro");
    expect(form + edit).not.toContain("—");
  });
});
