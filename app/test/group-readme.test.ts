import "./fixture.ts";

import { createHash } from "node:crypto";
import { beforeEach, describe, expect, mock, test } from "bun:test";

// The README intro card: the server fetches the README, renders it to safe HTML with Bun's
// Markdown parser and its own callbacks, and stores that; the client inserts only that HTML.
// GitHub is a fake; nothing here loads a page. The point of most of this file is what a README
// is NOT allowed to do.
const grants = await import("../src/grants.ts");
mock.module("../src/grants.ts", () => ({ ...grants, createChannel: async () => {}, setChannelTopic: async () => {}, unregisterChannel: async () => {}, purgeChannelHistory: async (channel: string) => ({ channel, scanned: 0, deleted: 0, failed: 0, skipped: 0, partial: false }), }));
const adminOps = await import("../src/admin-ops.ts");
mock.module("../src/admin-ops.ts", () => ({ ...adminOps, opAdmins: async () => {} }));

process.env.IRC_CHANNEL = "#lobby";
const { db } = await import("../src/db.ts");
const { app } = await import("../src/server.ts");
const { makeProject } = await import("./project-fixture.ts");
const { repoReadme, README_MAX_BYTES } = await import("../src/github-app.ts");
const readmes = await import("../src/group-readme.ts");
const { setGroupIconRefresher, setGroupReadmeRefresher } = await import("../src/routes/channel-groups.ts");
const { onlyAllowedHtml, readmeHref, renderReadme, withoutHtml } = await import("../src/readme-render.ts");
const { createReadmeCard, readmeTarget } = await import("@client/readme-card.ts");
const { createSidebarLists } = await import("@client/features/sidebar-lists.ts");

const sha = (value: string) => createHash("sha256").update(value).digest("hex");
db.query("INSERT OR IGNORE INTO accounts (nick, email, role, kind, verified_at, created_at) VALUES ('ada', 'ada@example.com', 'member', 'human', 1, 1)").run();
db.query("INSERT OR IGNORE INTO sessions (token_hash, nick, created_at) VALUES (?, 'bitbonsai', ?)").run(sha("admin-session"), Date.now());
db.query("INSERT OR IGNORE INTO sessions (token_hash, nick, created_at) VALUES (?, 'ada', ?)").run(sha("ada-session"), Date.now());
const adminHeaders = { Cookie: "slirc_session=admin-session", Origin: "https://app.example.test", "Content-Type": "application/json", "X-Slirc-Admin": "1" };
const adminCall = (method: string, path: string, body: unknown = {}) => app.request(path, { method, headers: adminHeaders, body: JSON.stringify(body) });
const ada = { Cookie: "slirc_session=ada-session" };
const github = (body: string, status = 200) => (async (url: string, init: RequestInit) => {
  expect(url).toBe("https://api.github.com/repos/squidowl/halloy/readme");
  expect((init.headers as Record<string, string>).Accept).toBe("application/vnd.github.raw+json");
  expect((init.headers as Record<string, string>).Authorization).toBeUndefined();
  return new Response(body, { status });
}) as never;
const make = () => makeProject();
const REPO = "squidowl/halloy";

beforeEach(() => {
  setGroupIconRefresher(async () => false);
  setGroupReadmeRefresher(async () => false);
  db.exec("DELETE FROM channel_group_members; DELETE FROM channel_groups; DELETE FROM channels; DELETE FROM channel_members; DELETE FROM group_readmes");
});

describe("fetching and storing", () => {
  test("the README is read raw, and one over 200 KB is refused whole", async () => {
    expect(README_MAX_BYTES).toBe(200 * 1024);
    expect(await repoReadme(REPO, github("# Halloy\n"))).toBe("# Halloy\n");
    expect(await repoReadme(REPO, github("x".repeat(README_MAX_BYTES)))).toHaveLength(README_MAX_BYTES);
    expect(await repoReadme(REPO, github("x".repeat(README_MAX_BYTES + 1)))).toBeNull();
    expect(await repoReadme(REPO, github("é".repeat(README_MAX_BYTES / 2 + 1)))).toBeNull();
    for (const [body, status] of [["Not Found", 404], ["rate limited", 403], ["   ", 200], ["", 200]] as const) expect(await repoReadme(REPO, github(body, status))).toBeNull();
    expect(await repoReadme(REPO, (async () => new Response(null, { status: 302, headers: { Location: "https://evil.example/readme" } })) as never)).toBeNull();
    expect(await repoReadme(REPO, (async () => { throw new Error("offline"); }) as never)).toBeNull();
    expect(await repoReadme("not a repo", github("# x"))).toBeNull();
  });

  test("a stored README reaches members as text; a failed fetch leaves the group with no card", async () => {
    setGroupReadmeRefresher(async () => { throw new Error("GitHub is down"); });
    await make();
    const mine = async () => ((await (await app.request("/auth/me", { headers: ada })).json()) as any).channelGroups[0];
    expect((await mine()).readmeVersion).toBe(0);
    expect((await app.request("/api/groups/halloy/readme", { headers: ada })).status).toBe(404);
    for (const fetcher of [github("Not Found", 404), github("x".repeat(README_MAX_BYTES + 1)), (async () => { throw new Error("offline"); }) as never]) {
      expect(await readmes.refreshGroupReadme("halloy", { github: fetcher })).toBe(false);
    }
    expect((await mine()).readmeVersion).toBe(0);

    expect(await readmes.refreshGroupReadme("halloy", { github: github("# Halloy\n<script>alert(1)</script>"), now: 4321 })).toBe(true);
    expect((await mine()).readmeVersion).toBe(4321);
    const response = await app.request("/api/groups/halloy/readme?v=4321", { headers: ada });
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toContain("application/json");
    // What is sent is the server's HTML. The README's own text is kept in the database only.
    expect(await response.json()).toEqual({ slug: "halloy", repo: REPO, version: 4321, html: "<h3>Halloy</h3>", preview: "<h3>Halloy</h3>", more: false });
    expect((db.query("SELECT markdown FROM group_readmes").get() as any).markdown).toContain("<script>");

    // Gone on GitHub, or the group now names another repository: the stored text is not shown.
    db.query("UPDATE channel_groups SET repo_full_name = 'other/repo' WHERE slug = 'halloy'").run();
    expect((await mine()).readmeVersion).toBe(0);
    expect((await app.request("/api/groups/halloy/readme", { headers: ada })).status).toBe(404);
    db.query("UPDATE channel_groups SET repo_full_name = ? WHERE slug = 'halloy'").run(REPO);
    expect(await readmes.refreshGroupReadme("halloy", { github: github("gone", 404) })).toBe(false);
    expect(db.query("SELECT COUNT(*) AS n FROM group_readmes").get()).toEqual({ n: 0 });
    expect(await readmes.refreshGroupReadme("nope")).toBe(false);
  });

  test("it is read when a project goes live, and on Refresh README", async () => {
    const asked: string[] = [];
    setGroupReadmeRefresher(async (slug) => { asked.push(slug); return true; });
    await make();
    expect(asked).toEqual(["halloy"]);
    const refreshed = await adminCall("POST", "/api/admin/groups/halloy/readme");
    expect([refreshed.status, ((await refreshed.json()) as any).found]).toEqual([200, true]);
    expect(asked).toHaveLength(2);
    expect((await app.request("/api/admin/groups/halloy/readme", { method: "POST", headers: { ...adminHeaders, Cookie: "slirc_session=ada-session" }, body: "{}" })).status).toBe(403);
    expect((await adminCall("POST", "/api/admin/groups/nope/readme")).status).toBe(404);
  });

  test("a suspended or deleted group gives its README to nobody", async () => {
    await make();
    await readmes.refreshGroupReadme("halloy", { github: github("# Halloy") });
    await adminCall("PATCH", "/api/admin/groups/halloy", { status: "suspended" });
    expect((await app.request("/api/groups/halloy/readme", { headers: ada })).status).toBe(404);
    await adminCall("DELETE", "/api/admin/groups/halloy");
    expect(db.query("SELECT COUNT(*) AS n FROM group_readmes").get()).toEqual({ n: 0 });
    expect((await app.request("/api/groups/halloy/readme", { headers: ada })).status).toBe(404);
  });
});

describe("rendering on the server", () => {
  const html = (markdown: string) => renderReadme(markdown, REPO)?.html ?? "";
  const hrefs = (markdown: string) => [...html(markdown).matchAll(/href="([^"]*)"/g)].map((match) => match[1]!);
  const tags = (rendered: string) => [...new Set([...rendered.matchAll(/<\/?([a-z0-9]+)/g)].map((match) => match[1]!))].sort();

  test("Bun's parser alone is not safe, which is why every callback is ours", () => {
    // With no callbacks raw HTML comes straight through. This is the default being guarded against.
    expect(Bun.markdown.render("<script>alert(1)</script>\n\nx <img src=x onerror=alert(1)>")).toContain("<script>alert(1)</script>");
    // Text reaches callbacks unescaped, so one that only wraps would pass markup on.
    expect(Bun.markdown.render("a <b>", { text: (text) => text, paragraph: (children) => children })).toContain("<b>");
  });

  test("raw HTML never comes through: tags go, script and style go with their contents", () => {
    const hostile = [
      '<script>alert("pwned")</script>', "<SCRIPT src=https://evil.example/x.js></SCRIPT>", "<style>body{display:none}</style>",
      '<iframe src="https://evil.example"></iframe>', '<img src=x onerror="alert(1)">', '<a href="javascript:alert(1)" onclick="steal()">click me</a>',
      '<svg onload="alert(1)"><circle/></svg>', '<div style="position:fixed" onmouseover="x()">hover</div>', "<!-- <script>hidden()</script> -->",
      '<p align="center" class="x" id="y"><b>Bold</b> words</p>', "<details><summary>More</summary>inside</details>", "text <span onclick=x()>span</span>",
      "<script>never closed, so the rest of the file goes with it",
    ].join("\n\n");
    const out = html(hostile);
    for (const forbidden of ["<script", "</script", "<style", "<iframe", "<img", "<svg", "<div", "<span", "onerror", "onclick", "onload", "onmouseover", "alert(", "pwned", "steal", "hidden()", "display:none", "position:fixed", "javascript:", "evil.example", "never closed", "class=", "style=", "id=", "align="]) {
      expect(out.toLowerCase()).not.toContain(forbidden.toLowerCase());
    }
    // The words between tags stay, as text, and only our own tags are in the result.
    for (const kept of ["click me", "hover", "Bold", "words", "More", "inside", "span"]) expect(out).toContain(kept);
    expect(tags(out)).toEqual(["p"]);
    expect(hrefs(hostile)).toEqual([]);
    expect(onlyAllowedHtml(out)).toBe(true);
  });

  test("even with the tidy-up pass skipped, HTML only ever comes out escaped", () => {
    // Entities decode to real angle brackets inside the parser, after the tidy-up pass has run.
    const out = html("&lt;script&gt;alert(1)&lt;/script&gt; &#60;img src=x onerror=alert(1)&#62; &lt;a href=&quot;javascript:x&quot;&gt;");
    expect(out).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(out).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(out).toContain("&quot;javascript:x&quot;");
    expect(tags(out)).toEqual(["p"]);
    // A tag that never closes is not a tag to the tidy-up pass. It still only comes out as words.
    const open = html("text <img src=1 onerror=alert(2)//");
    expect(open).toBe("<p>text &lt;img src=1 onerror=alert(2)//</p>");
    // Quotes in a link's address cannot close the attribute and start another.
    const link = html('[x](https://ok.example/a"onmouseover="alert(1))');
    expect(link).not.toMatch(/onmouseover="/);
    expect(onlyAllowedHtml(link)).toBe(true);
  });

  test("code keeps its angle brackets, escaped", () => {
    expect(html("Use `Vec<String>` here.\n\n```html\n<script>alert(1)</script> && \"x\"\n```\n")).toBe(
      "<p>Use <code>Vec&lt;String&gt;</code> here.</p>\n<pre><code>&lt;script&gt;alert(1)&lt;/script&gt; &amp;&amp; &quot;x&quot;\n</code></pre>");
  });

  test("only https links are links; javascript:, data:, mailto: and http: stay words", () => {
    for (const bad of ["javascript:alert(1)", "JaVaScRiPt:alert(1)", " javascript:alert(1)", "java\tscript:alert(1)", "data:text/html,<b>x</b>", "data:image/png;base64,AAAA", "vbscript:x", "mailto:a@b.c", "http://plain.example", "ftp://x.example", "//evil.example/x", "file:///etc/passwd", "https://user:pw@host.example/", ""]) {
      expect(readmeHref(bad, REPO)).toBe("");
    }
    expect(readmeHref("https://halloy.chat/docs", REPO)).toBe("https://halloy.chat/docs");
    const markdown = "[a](javascript:alert(1)) [b](data:text/html,x) [c](mailto:a@b.c) [d](http://plain.example) [e](https://ok.example/x) <https://auto.example> https://bare.example/path. www.nolink.example a@b.example";
    expect(hrefs(markdown)).toEqual(["https://ok.example/x", "https://auto.example/", "https://bare.example/path"]);
    const out = html(markdown);
    expect(out).not.toMatch(/javascript:|data:text|mailto:/);
    expect(out).toContain("a b c d ");
    // Every link opens in a new tab and tells the other site nothing.
    expect(out.match(/<a /g)!.length).toBe(out.match(/ target="_blank" rel="noopener noreferrer nofollow ugc">/g)!.length);
  });

  test("an HTML <a> with an http or https href stays a link, with only our own attributes", () => {
    expect(html('<p align="center"><a href="https://myarc.dev/download/"><b>Download beta</b></a> · <a href="http://plain.example/x?a=1&amp;b=2">Site</a></p>')).toBe(
      '<p><a href="https://myarc.dev/download/" target="_blank" rel="noopener noreferrer nofollow ugc">Download beta</a> · <a href="http://plain.example/x?a=1&amp;b=2" target="_blank" rel="noopener noreferrer nofollow ugc">Site</a></p>');
  });

  test("an HTML <a> to javascript:, data: or a relative path is only its words", () => {
    const out = html('<a href="javascript:alert(1)">one</a> <a href=" JaVaScRiPt:alert(1)">two</a> <a href="data:text/html,x">three</a> <a href="docs/x.md">four</a> <a href="//evil.example/">five</a> <a>six</a>');
    expect(out).toBe("<p>one two three four five six</p>");
  });

  test("an HTML <a> loses every attribute but its href, and a badge inside one goes", () => {
    const out = html('<a onclick="steal()" href="https://ok.example/" class="x" style="color:red" target="_self" rel="opener" id="y">ok</a>\n\n<a href="https://app.slirc.org/g/myarc"><img src="https://img.shields.io/x" alt="Chat"></a>');
    expect(out).toBe('<p><a href="https://ok.example/" target="_blank" rel="noopener noreferrer nofollow ugc">ok</a></p>');
  });

  test("relative links and anchors point at the repository on GitHub, and cannot leave it", () => {
    expect(readmeHref("docs/guide.md", REPO)).toBe("https://github.com/squidowl/halloy/blob/HEAD/docs/guide.md");
    expect(readmeHref("./CONTRIBUTING.md#setup", REPO)).toBe("https://github.com/squidowl/halloy/blob/HEAD/CONTRIBUTING.md#setup");
    expect(readmeHref("/LICENSE", REPO)).toBe("");
    expect(readmeHref("#installation", REPO)).toBe("https://github.com/squidowl/halloy#installation");
    expect(readmeHref("../../../../evil/repo/blob/main/x.md", REPO)).toBe("");
    expect(readmeHref("../../issues", REPO)).toBe("https://github.com/squidowl/halloy/issues");
    expect(hrefs("See [the guide](docs/guide.md) and [install](#install).")).toEqual(["https://github.com/squidowl/halloy/blob/HEAD/docs/guide.md", "https://github.com/squidowl/halloy#install"]);
  });

  test("images are never loaded: badges go, other images become a link named by their alt text", () => {
    const markdown = "[![CI](https://img.shields.io/ci.svg)](https://github.com/squidowl/halloy/actions) [![Chat](https://badge.example/b.svg)](https://chat.example)\n\n![Screenshot of Halloy](assets/shot.png)\n\n![](https://tracker.example/pixel.gif)\n\n![evil](javascript:alert(1))\n\n<img src=\"https://tracker.example/p.png\" alt=\"logo\">";
    const out = html(markdown);
    expect(out).toBe('<p><a href="https://github.com/squidowl/halloy/blob/HEAD/assets/shot.png" target="_blank" rel="noopener noreferrer nofollow ugc">Screenshot of Halloy (image)</a></p>\n<p>evil</p>');
    expect(out).not.toMatch(/<img|shields|badge\.example|tracker\.example|src=/);
  });

  test("headings, lists, tables, quotes, code and rules use a small fixed set of tags", () => {
    const out = html("Title\n=====\n\n## Install\n- one **bold** ~~old~~\n  - nested\n- [x] done\n\n3. third\n4. fourth\n\n| Name | Value |\n| --- | :-: |\n| a | _b_ |\n\n> quoted\n\n---\n<h3 id=\"x\">From HTML</h3>\n\n###### six");
    expect(out.split("\n")).toEqual([
      "<h3>Title</h3>", "<h4>Install</h4>", "<ul><li>one <strong>bold</strong> <del>old</del><ul><li>nested</li></ul></li><li>☑ done</li></ul>", '<ol start="3"><li>third</li><li>fourth</li></ol>',
      "<table><thead><tr><th>Name</th><th>Value</th></tr></thead><tbody><tr><td>a</td><td><em>b</em></td></tr></tbody></table>", "<blockquote><p>quoted</p></blockquote>", "<hr>", "<h5>From HTML</h5>", "<h6>six</h6>",
    ]);
    expect(onlyAllowedHtml(out)).toBe(true);
  });

  test("the last check refuses anything that is not ours", () => {
    for (const bad of ["<script>x</script>", "<p onclick=\"x()\">a</p>", "<img src=x>", '<a href="javascript:x" target="_blank" rel="noopener noreferrer nofollow ugc">a</a>', '<a href="https://ok.example/">a</a>', '<p class="x">a</p>', "<p", '<ol start="1" onclick="x">', "<iframe>", "<P>shout</P>"]) {
      expect(onlyAllowedHtml(bad)).toBe(false);
    }
    expect(onlyAllowedHtml('<p>a &lt;b&gt; <a href="https://ok.example/?a=1&amp;b=2" target="_blank" rel="noopener noreferrer nofollow ugc">x</a></p><ol start="3"><li>y</li></ol><hr>')).toBe(true);
  });

  test("the opening for the collapsed card is whole blocks, and what is clipped holds no link", () => {
    const long = renderReadme(["# Halloy", "An IRC client.", "- a", "- b", "- c", "- [d](https://d.example)", "- e", "- f", "", "## Later", "More text."].join("\n"), REPO)!;
    expect(long.more).toBe(true);
    expect(long.preview.split("\n").map((block) => block.slice(0, 4))).toEqual(["<h3>", "<p>A", "<ul>"]);
    expect(long.html).toContain('href="https://d.example/"');
    // The list runs past the sixth line and is clipped by the card: its link is plain words there.
    expect(long.preview).not.toContain("<a ");
    expect(long.preview).toContain("<li>d</li>");
    expect(long.preview).not.toContain("Later");
    const short = renderReadme("# Halloy\n\nAn [IRC](https://irc.example) client.", REPO)!;
    expect(short).toEqual({ html: short.html, preview: short.html, more: false });
    expect(short.preview).toContain("<a ");
  });

  test("nothing to show, a wrong repository name, or a Bun without the parser gives no README", () => {
    for (const empty of ["", "   \n", "<script>only()</script>", "<!-- comment -->", "[![badge](https://b.example/x.svg)](https://b.example)"]) expect(renderReadme(empty, REPO)).toBeNull();
    expect(renderReadme("# x", "../evil")).toBeNull();
    // What an older Bun gives: no Bun.markdown, or one without render.
    for (const missing of [null, "not a function", {}]) expect(renderReadme("# x", REPO, missing)).toBeNull();
    // A parser that throws, or that slips a tag of its own in, also ends in no card.
    expect(renderReadme("# x", REPO, () => { throw new Error("parser bug"); })).toBeNull();
    expect(renderReadme("# x", REPO, () => "<p>fine</p><script>alert(1)</script>")).toBeNull();
    expect(renderReadme("# x", REPO)).not.toBeNull();
    expect(withoutHtml("a <b>bold</b> `<kept>`")).toBe("a bold `<kept>`");
  });

  test("the card inserts HTML in exactly one place, and it is the server's", async () => {
    const shell = await Bun.file(new URL("../public/index.html", import.meta.url)).text();
    const start = shell.indexOf('<section class="readme-card"');
    const card = shell.slice(start, shell.indexOf("</section>", start));
    expect(start).toBeGreaterThan(0);
    expect(card.match(/x-html=/g)).toEqual(["x-html="]);
    expect(card).toContain('<div class="readme-body" id="readme-card-body" x-html="readmeCard.shownHtml()"></div>');
    expect(card).not.toContain("<img");
    expect(card).toContain(':aria-expanded="readmeCard.open ? \'true\' : \'false\'" aria-controls="readme-card-body"');
    // It sits first in the message list, outside any message.
    expect(shell.indexOf('<div id="messages"')).toBeLessThan(start);
    expect(start).toBeLessThan(shell.indexOf('x-for="message in'));
    // The client holds no Markdown reader of its own for READMEs.
    const client = await Bun.file(new URL("../client/readme-card.ts", import.meta.url)).text();
    expect(client).not.toMatch(/markdown|innerHTML|DOMParser/);
  });
});

describe("the card", () => {
  const group = (readmeVersion = 7) => ({ slug: "halloy", name: "Halloy", description: "", repo: REPO, memberCount: 1, readmeVersion, channels: [{ channel: "#halloy-general", name: "general", heading: "", link: "" }, { channel: "#halloy-issues", name: "issues", heading: "", link: "" }] });
  const state = (patch: Record<string, unknown> = {}) => ({ channel: "#halloy-general", direct: false, activeThread: null, notesOpen: false, channelGroups: [group()], ...patch }) as any;
  const answer = { slug: "halloy", repo: REPO, version: 7, html: "<h3>Halloy</h3>\n<p>An IRC client.</p>\n<h4>Later</h4>", preview: "<h3>Halloy</h3>", more: true };

  test("only the group's #general gets it, and only with a stored README", () => {
    expect(readmeTarget(state())).toEqual({ slug: "halloy", version: 7 });
    for (const patch of [{ channel: "#halloy-issues" }, { channel: "#lobby" }, { channel: "halloy" }, { direct: true }, { activeThread: { parent: "#halloy-general" } }, { notesOpen: true }, { channelGroups: [group(0)] }, { channelGroups: [] }]) {
      expect(readmeTarget(state(patch))).toBeNull();
    }
  });

  test("it loads once, shows the opening, opens and closes, and leaves when the channel changes", async () => {
    const core = state();
    const asked: string[] = [];
    const card = createReadmeCard((value) => value, { core, nextTick: (callback) => callback(), fetcher: (async (url: string) => { asked.push(url); return Response.json(answer); }) as never });
    expect(card.visible()).toBe(false);
    card.sync(); card.sync();
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(asked).toEqual(["/api/groups/halloy/readme?v=7"]);
    expect(card.visible()).toBe(true);
    expect([card.open, card.more, card.repo, card.url()]).toEqual([false, true, REPO, "https://github.com/squidowl/halloy#readme"]);
    expect(card.shownHtml()).toBe("<h3>Halloy</h3>");
    card.toggle();
    expect(card.open).toBe(true);
    expect(card.shownHtml()).toBe(answer.html);
    card.toggle();
    expect(card.open).toBe(false);

    core.channel = "#halloy-issues"; card.sync();
    expect(card.visible()).toBe(false);
    expect(card.shownHtml()).toBe("");
    core.channel = "#halloy-general"; card.sync();
    expect(card.visible()).toBe(true);
    expect(asked).toHaveLength(1);
  });

  test("a failed fetch, or an answer without the server's HTML, gives no card", async () => {
    for (const fetcher of [async () => Response.json({ error: "no README" }, { status: 404 }), async () => { throw new Error("offline"); }, async () => Response.json({ repo: REPO, markdown: "# only the source" }), async () => Response.json({ ...answer, html: "" }), async () => Response.json({ ...answer, repo: "../evil" })]) {
      const card = createReadmeCard((value) => value, { core: state(), nextTick: (callback) => callback(), fetcher: fetcher as never });
      card.sync();
      await new Promise((resolve) => setTimeout(resolve, 5));
      expect(card.visible()).toBe(false);
    }
  });
});

describe("the header's link button", () => {
  const heading = (link: string, iconUrl: string) => {
    const ui: any = { account: "eve", activeThread: null, agentProfiles: {}, channel: "#halloy-general", channelDetails: [], channelOrder: [], direct: false, directs: [], mutedRooms: [], notesOpen: false, openRooms: {}, pendingDmVersion: 0, roomLabel: "", starred: [], collapsedGroups: [], avatarStatusLabel: () => "", channels: [],
      channelGroups: [{ slug: "halloy", name: "Halloy", description: "", repo: REPO, memberCount: 1, iconUrl, channels: [{ channel: "#halloy-general", name: "general", heading: "Chat", link }] }] };
    return createSidebarLists({ state: { authorized: [], scope: null } as any, ui, pendingDirectRows: () => [], applyUnreadChrome: () => {}, menus: () => ({}) as any }).channelHeading();
  };

  test("GitHub mark for a GitHub link, the group's icon for another link, the plain glyph without one", async () => {
    const icon = "/api/groups/halloy/icon?v=5";
    expect(heading("https://github.com/squidowl/halloy/issues", icon)).toMatchObject({ mark: "github", iconUrl: "", label: "github.com/squidowl/halloy/issues" });
    expect(heading("https://mcpvault.org", icon)).toMatchObject({ mark: "group", iconUrl: icon, label: "mcpvault.org" });
    expect(heading("https://mcpvault.org", "")).toMatchObject({ mark: "external", iconUrl: "" });
    // An icon address that is not this instance's own is never drawn.
    expect(heading("https://mcpvault.org", "https://mcpvault.org/favicon.ico")).toMatchObject({ mark: "external", iconUrl: "" });
    expect(heading("https://github.com.evil.example/x", "")).toMatchObject({ mark: "external" });
    expect(heading("", icon)).toMatchObject({ link: "", iconUrl: icon, mark: "group" });

    const shell = await Bun.file(new URL("../public/index.html", import.meta.url)).text();
    const start = shell.indexOf('<a class="header-icon channel-heading-link"');
    const button = shell.slice(start, shell.indexOf("</a>", start));
    expect(button).toContain(":aria-label=\"'Open ' + channelHeading().label\"");
    expect(button).toContain('<svg class="github-mark" aria-hidden="true" x-show="channelHeading().mark === \'github\'"');
    expect(button).toContain('<img class="channel-link-icon" x-show="channelHeading().mark === \'group\'" :src="channelHeading().iconUrl || null" alt="" />');
    expect(button).toContain('x-show="channelHeading().mark === \'external\'" x-html="lucideIcon(\'external-link\')"');
  });
});
