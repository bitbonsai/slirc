import "./fixture.ts";

import { createHash } from "node:crypto";
import { beforeEach, describe, expect, mock, test } from "bun:test";

// A group's icon: found in a page, fetched through the guarded fetch, checked, stored and served
// from this instance. Other sites and GitHub are fakes here; the address guard is the real one.
const grants = await import("../src/grants.ts");
mock.module("../src/grants.ts", () => ({ ...grants, createChannel: async () => {}, setChannelTopic: async () => {}, unregisterChannel: async () => {}, purgeChannelHistory: async (channel: string) => ({ channel, scanned: 0, deleted: 0, failed: 0, skipped: 0, partial: false }), }));
const adminOps = await import("../src/admin-ops.ts");
mock.module("../src/admin-ops.ts", () => ({ ...adminOps, opAdmins: async () => {} }));

delete process.env.EMBED_ALLOW_PRIVATE;
process.env.IRC_CHANNEL = "#lobby";
const { db } = await import("../src/db.ts");
const { app } = await import("../src/server.ts");
// GitHub is never asked from this file: the routes get a fetch that is always offline.
(await import("../src/routes/channel-groups.ts")).setGroupGithubFetch((async () => { throw new Error("offline"); }) as never);
const icons = await import("../src/group-icon.ts");
const { fetchPublic, ResponseTooLarge } = await import("../src/safe-fetch.ts");
const { repoHomepage } = await import("../src/github-app.ts");
const { setGroupIconRefresher } = await import("../src/routes/channel-groups.ts");
const { createSidebarLists } = await import("@client/features/sidebar-lists.ts");

const sha = (value: string) => createHash("sha256").update(value).digest("hex");
db.query("INSERT OR IGNORE INTO accounts (nick, email, role, kind, verified_at, created_at) VALUES ('ada', 'ada@example.com', 'member', 'human', 1, 1)").run();
db.query("INSERT OR IGNORE INTO sessions (token_hash, nick, created_at) VALUES (?, 'bitbonsai', ?)").run(sha("admin-session"), Date.now());
db.query("INSERT OR IGNORE INTO sessions (token_hash, nick, created_at) VALUES (?, 'ada', ?)").run(sha("ada-session"), Date.now());
const adminHeaders = { Cookie: "slirc_session=admin-session", Origin: "https://app.example.test", "Content-Type": "application/json", "X-Slirc-Admin": "1" };
const adminCall = (method: string, path: string, body: unknown = {}) => app.request(path, { method, headers: adminHeaders, body: JSON.stringify(body) });

// A real 1x1 PNG, and the same picture inside an ICO file.
const PNG = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=="), (char) => char.charCodeAt(0));
const ICO = (() => {
  const file = new Uint8Array(22 + PNG.length);
  const view = new DataView(file.buffer);
  view.setUint16(2, 1, true); view.setUint16(4, 1, true);
  file[6] = 1; file[7] = 1; view.setUint16(10, 1, true); view.setUint16(12, 32, true);
  view.setUint32(14, PNG.length, true); view.setUint32(18, 22, true);
  file.set(PNG, 22);
  return file;
})();
const text = (value: string) => new TextEncoder().encode(value);

// Other sites: an address to what it answers. Anything not listed is a 404.
type Site = { status?: number; type?: string; body: Uint8Array | string; redirectTo?: string };
function web(sites: Record<string, Site>) {
  const asked: string[] = [];
  const fetcher = (async (url: URL) => {
    asked.push(url.href);
    const site = sites[url.href];
    const body = typeof site?.body === "string" ? text(site.body) : site?.body ?? new Uint8Array();
    return {
      status: site ? site.status ?? 200 : 404, ok: !!site && (site.status ?? 200) < 300, finalUrl: new URL(site?.redirectTo ?? url.href),
      header: (name: string) => (name.toLowerCase() === "content-type" ? site?.type ?? "text/html" : null),
      text: async (limit: number) => new TextDecoder().decode(body.subarray(0, limit)),
      bytes: async (limit: number) => { if (body.length > limit) throw new ResponseTooLarge(); return body; },
      close: () => {},
    };
  }) as never;
  return { fetcher, asked };
}
const github = (homepage: unknown, status = 200) => (async () => Response.json({ full_name: "squidowl/halloy", homepage }, { status })) as never;
const isWebp = (bytes: Uint8Array | null) => !!bytes && icons.sniffIcon(bytes) === "webp";

beforeEach(() => {
  setGroupIconRefresher(async () => false);
  db.exec("DELETE FROM channel_group_members; DELETE FROM channel_groups; DELETE FROM channels; DELETE FROM channel_members; DELETE FROM uploads");
});

describe("finding the favicon", () => {
  test("the page's own icon links come first, https only, never SVG", () => {
    const html = `<head>
      <link rel="stylesheet" href="/site.css">
      <link rel="apple-touch-icon" href="/touch.png">
      <link rel="mask-icon" href="/mask.svg">
      <link rel='icon' type='image/svg+xml' href='/logo.svg'>
      <link href="/img/favicon-32.png" sizes="32x32" rel="shortcut icon">
      <LINK REL=icon HREF=https://cdn.example.com/fav.ico>
      <link rel="icon" href="http://halloy.example/plain-http.png">
      <link rel="icon" href="javascript:alert(1)">
      <link rel="icon" href="/img/favicon-32.png">
    </head>`;
    expect(icons.faviconCandidates(html, new URL("https://halloy.example/docs/")).map((url) => url.href)).toEqual([
      "https://halloy.example/img/favicon-32.png", "https://cdn.example.com/fav.ico", "https://halloy.example/touch.png",
    ]);
    expect(icons.faviconCandidates("<p>no head</p>", new URL("https://halloy.example/"))).toEqual([]);
  });

  test("the icon named in the HTML is fetched and stored as a small WebP", async () => {
    const { fetcher, asked } = web({
      "https://halloy.example/": { body: '<link rel="icon" href="/fav.png">' },
      "https://halloy.example/fav.png": { type: "image/png", body: PNG },
    });
    expect(isWebp(await icons.fetchFavicon("https://halloy.example/", fetcher))).toBe(true);
    expect(asked).toEqual(["https://halloy.example/", "https://halloy.example/fav.png"]);
  });

  test("without a usable link it falls back to /favicon.ico, on the page it was redirected to", async () => {
    const { fetcher, asked } = web({
      "https://halloy.example/": { body: "<title>Halloy</title>", redirectTo: "https://www.halloy.example/home" },
      "https://www.halloy.example/favicon.ico": { type: "image/x-icon", body: ICO },
    });
    expect(isWebp(await icons.fetchFavicon("https://halloy.example/", fetcher))).toBe(true);
    expect(asked).toEqual(["https://halloy.example/", "https://www.halloy.example/favicon.ico"]);
    // A page that does not answer still has its /favicon.ico tried.
    const down = web({ "https://halloy.example/favicon.ico": { type: "image/x-icon", body: ICO } });
    expect(isWebp(await icons.fetchFavicon("https://halloy.example/", down.fetcher))).toBe(true);
  });

  test("what is not really an image, or is too large, is refused", async () => {
    const page = { body: '<link rel="icon" href="/fav.png">' };
    for (const body of [
      "<html>not an image, whatever the type says</html>",
      '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
      new Uint8Array(icons.ICON_MAX_BYTES + 1).fill(1),
      new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]),
      new Uint8Array([0, 0, 1, 0, 1, 0, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9]),
      new Uint8Array(),
    ]) {
      const { fetcher } = web({ "https://halloy.example/": page, "https://halloy.example/fav.png": { type: "image/png", body }, "https://halloy.example/favicon.ico": { type: "image/x-icon", body } });
      expect(await icons.fetchFavicon("https://halloy.example/", fetcher)).toBeNull();
    }
    expect(icons.sniffIcon(text("GIF89a"))).toBeNull();
    expect(await icons.iconRendition(PNG)).not.toBeNull();
  });

  test("only https, and an icon that ends on plain http is dropped", async () => {
    const none = web({});
    for (const homepage of ["http://halloy.example/", "ftp://halloy.example/", "https://user:pw@halloy.example/", "not a url", ""]) expect(await icons.fetchFavicon(homepage, none.fetcher)).toBeNull();
    expect(none.asked).toEqual([]);
    const { fetcher } = web({ "https://halloy.example/": { body: "" }, "https://halloy.example/favicon.ico": { type: "image/png", body: PNG, redirectTo: "http://halloy.example/favicon.ico" } });
    expect(await icons.fetchFavicon("https://halloy.example/", fetcher)).toBeNull();
  });

  test("the address guard still applies: a homepage on a private address is never read", async () => {
    let resolved = 0;
    const guarded = ((url: URL, options: object) => fetchPublic(url, { ...options, resolve: async () => { resolved += 1; return ["10.0.0.5"]; } })) as never;
    expect(await icons.fetchFavicon("https://intranet.example/", guarded)).toBeNull();
    expect(resolved).toBeGreaterThan(0);
    for (const literal of ["https://127.0.0.1/", "https://169.254.169.254/latest/meta-data/", "https://[::1]/"]) expect(await icons.fetchFavicon(literal, fetchPublic)).toBeNull();
  });
});

describe("the repository's homepage", () => {
  test("only a plain https site counts", async () => {
    expect(await repoHomepage("squidowl/halloy", github("https://halloy.example"))).toBe("https://halloy.example/");
    for (const homepage of ["", null, "http://halloy.example", "https://github.com/squidowl/halloy", "javascript:alert(1)", "https://a b.example", 7]) expect(await repoHomepage("squidowl/halloy", github(homepage))).toBeNull();
    expect(await repoHomepage("squidowl/halloy", github("https://halloy.example", 403))).toBeNull();
    expect(await repoHomepage("not a repo", github("https://halloy.example"))).toBeNull();
    expect(await repoHomepage("squidowl/halloy", (async () => { throw new Error("offline"); }) as never)).toBeNull();
  });
});

describe("a group's icon", () => {
  const sites = () => web({ "https://halloy.example/": { body: '<link rel="icon" href="/fav.png">' }, "https://halloy.example/fav.png": { type: "image/png", body: PNG } });
  const make = async () => { expect((await adminCall("POST", "/api/admin/groups", { slug: "halloy", name: "Halloy", repo: "squidowl/halloy" })).status).toBe(201); };

  test("it is stored here, served from here, and members get only this instance's address", async () => {
    await make();
    expect((await app.request("/api/groups/halloy/icon")).status).toBe(404);
    expect(await icons.refreshGroupIcon("halloy", { github: github("https://halloy.example"), fetcher: sites().fetcher, now: 1234 })).toBe(true);
    const mine = ((await (await app.request("/auth/me", { headers: { Cookie: "slirc_session=ada-session" } })).json()) as any).channelGroups[0];
    expect(mine.iconUrl).toBe("/api/groups/halloy/icon?v=1234");

    const response = await app.request("/api/groups/halloy/icon?v=1234");
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe("image/webp");
    expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(response.headers.get("Content-Security-Policy")).toBe("default-src 'none'; sandbox");
    expect(isWebp(new Uint8Array(await response.arrayBuffer()))).toBe(true);
    expect((await app.request("/api/groups/halloy/icon", { headers: { "If-None-Match": response.headers.get("ETag")! } })).status).toBe(304);
    // The stored copy is not reachable as an ordinary upload.
    expect((await app.request("/uploads/group-icon-halloy", { headers: { Cookie: "slirc_session=ada-session" } })).status).not.toBe(200);

    // No homepage any more: the icon goes, the group stays.
    expect(await icons.refreshGroupIcon("halloy", { github: github(""), fetcher: sites().fetcher })).toBe(false);
    expect((await app.request("/api/groups/halloy/icon")).status).toBe(404);
    expect(((await (await adminCall("GET", "/api/admin/groups", undefined)).json()) as any).groups[0]).toMatchObject({ slug: "halloy", iconUrl: "" });
  });

  test("a failed or refused lookup leaves the group created, with no icon", async () => {
    setGroupIconRefresher(async () => { throw new Error("the other site is down"); });
    await make();
    expect(((await (await adminCall("GET", "/api/admin/groups", undefined)).json()) as any).groups[0]).toMatchObject({ slug: "halloy", status: "active", iconUrl: "" });
    for (const options of [
      { github: github("https://halloy.example", 500), fetcher: sites().fetcher },
      { github: github("https://halloy.example"), fetcher: web({}).fetcher },
      { github: github("https://halloy.example"), fetcher: (async () => { throw new Error("timed out"); }) as never },
    ]) expect(await icons.refreshGroupIcon("halloy", options)).toBe(false);
    expect(await icons.refreshGroupIcon("nope")).toBe(false);
    expect(db.query("SELECT COUNT(*) AS n FROM uploads").get()).toEqual({ n: 0 });
  });

  test("it is looked up when a group is made, when its repository changes, and on Remove icon", async () => {
    const asked: string[] = [];
    setGroupIconRefresher(async (slug) => { asked.push(slug); return true; });
    await make();
    await adminCall("PATCH", "/api/admin/groups/halloy", { name: "Halloy 2" });
    expect(asked).toEqual(["halloy"]);
    await adminCall("PATCH", "/api/admin/groups/halloy", { repo: "squidowl/other" });
    expect(asked).toEqual(["halloy", "halloy"]);
    const removed = await adminCall("DELETE", "/api/admin/groups/halloy/icon");
    expect(removed.status).toBe(200);
    expect(((await removed.json()) as any).found).toBe(true);
    expect(asked).toHaveLength(3);
    expect((await app.request("/api/admin/groups/halloy/icon", { method: "DELETE", headers: { ...adminHeaders, Cookie: "slirc_session=ada-session" }, body: "{}" })).status).toBe(403);
    expect((await adminCall("DELETE", "/api/admin/groups/nope/icon")).status).toBe(404);
  });

  const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
  const SVG = text('<?xml version="1.0"?><!-- mark --><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"><defs><linearGradient id="g"/></defs><circle cx="4" cy="4" r="4" fill="url(#g)"/></svg>');
  const upload = (mime: string, bytes: Uint8Array, slug = "halloy") => adminCall("POST", `/api/admin/groups/${slug}/icon`, { mime, data: b64(bytes) });

  test("an admin uploads a picture: it is rewritten as WebP, served from here, and marked as uploaded", async () => {
    await make();
    const done = await upload("image/png", PNG);
    expect(done.status).toBe(200);
    const group = ((await done.json()) as any).group;
    expect(group.iconUploaded).toBe(true);
    expect(group.iconUrl).toMatch(/^\/api\/groups\/halloy\/icon\?v=\d+$/);
    const served = await app.request(group.iconUrl);
    expect(served.headers.get("Content-Type")).toBe("image/webp");
    expect(icons.sniffIcon(new Uint8Array(await served.arrayBuffer()))).toBe("webp");

    expect((await upload("image/png", text("not a picture"))).status).toBe(400);
    expect((await upload("image/gif", PNG)).status).toBe(400);
    expect((await upload("image/png", PNG, "nope")).status).toBe(404);
    expect((await app.request("/api/admin/groups/halloy/icon", { method: "POST", headers: { ...adminHeaders, Cookie: "slirc_session=ada-session" }, body: JSON.stringify({ mime: "image/png", data: b64(PNG) }) })).status).toBe(403);
    expect((await adminCall("POST", "/api/admin/groups/halloy/icon", { mime: "image/png", data: "A".repeat(1_600_000) })).status).toBe(413);
  });

  test("an uploaded SVG is kept as it is and served sandboxed", async () => {
    await make();
    const done = await upload("image/svg+xml", SVG);
    expect(done.status).toBe(200);
    const served = await app.request(((await done.json()) as any).group.iconUrl);
    expect(served.headers.get("Content-Type")).toBe("image/svg+xml");
    expect(served.headers.get("Content-Security-Policy")).toBe("default-src 'none'; sandbox");
    expect(served.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(new Uint8Array(await served.arrayBuffer())).toEqual(SVG);
  });

  test("an SVG with script, handlers, embedded pages or anything from outside the file is refused", async () => {
    await make();
    const svg = (inner: string, attrs = "") => text(`<svg xmlns="http://www.w3.org/2000/svg" ${attrs}>${inner}</svg>`);
    for (const bad of [
      svg("<script>alert(1)</script>"),
      svg("<circle r='1'/>", 'onload="alert(1)"'),
      svg('<a href="javascript:alert(1)"><circle r="1"/></a>'),
      svg("<foreignObject><body/></foreignObject>"),
      svg('<image href="https://evil.example/x.png"/>'),
      svg('<use xlink:href="//evil.example/x.svg#a"/>'),
      svg("<style>@import url(https://evil.example/x.css);</style>"),
      svg('<rect fill="url(https://evil.example/x.svg#p)"/>'),
      text('<!DOCTYPE svg [<!ENTITY x "y">]><svg xmlns="http://www.w3.org/2000/svg">&x;</svg>'),
      text("<html><svg/></html>"),
      new Uint8Array([0xff, 0xfe, 0x3c, 0x00]),
      text(`<svg xmlns="http://www.w3.org/2000/svg">${"<g/>".repeat(30_000)}</svg>`),
    ]) {
      expect(icons.cleanSvg(bad)).toBeNull();
      expect((await upload("image/svg+xml", bad)).status).toBe(400);
    }
    expect(icons.cleanSvg(text('<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd"><svg xmlns="http://www.w3.org/2000/svg"><image href="data:image/png;base64,AAAA"/></svg>'))).not.toBeNull();
    expect((await app.request("/api/groups/halloy/icon")).status).toBe(404);
  });

  test("the favicon lookup never replaces an uploaded icon, and Remove icon goes back to the favicon", async () => {
    await make();
    await upload("image/svg+xml", SVG);
    expect(await icons.refreshGroupIcon("halloy", { github: github("https://halloy.example"), fetcher: sites().fetcher })).toBe(true);
    expect((await app.request("/api/groups/halloy/icon")).headers.get("Content-Type")).toBe("image/svg+xml");

    setGroupIconRefresher((slug) => icons.refreshGroupIcon(slug, { github: github("https://halloy.example"), fetcher: sites().fetcher, now: 99 }));
    const removed = await adminCall("DELETE", "/api/admin/groups/halloy/icon");
    const group = ((await removed.json()) as any).group;
    expect(group.iconUploaded).toBe(false);
    expect(group.iconUrl).toBe("/api/groups/halloy/icon?v=99");
    expect((await app.request("/api/groups/halloy/icon")).headers.get("Content-Type")).toBe("image/webp");
  });

  test("the homepage fills an empty website once, beside an uploaded icon too, and never over an admin's", async () => {
    await make();
    const website = () => groups().website;
    const groups = () => (db.query("SELECT website FROM channel_groups WHERE slug = 'halloy'").get() as { website: string });
    await icons.refreshGroupIcon("halloy", { github: github("https://halloy.example/"), fetcher: sites().fetcher });
    expect(website()).toBe("https://halloy.example");
    await icons.refreshGroupIcon("halloy", { github: github("https://other.example/"), fetcher: sites().fetcher });
    expect(website()).toBe("https://halloy.example");
    expect((await adminCall("PATCH", "/api/admin/groups/halloy", { website: "https://mine.example" })).status).toBe(200);
    await icons.refreshGroupIcon("halloy", { github: github("https://halloy.example/"), fetcher: sites().fetcher });
    expect(website()).toBe("https://mine.example");
    // Cleared, with an uploaded icon: the homepage is still read for the website, the icon stays.
    await adminCall("PATCH", "/api/admin/groups/halloy", { website: "" });
    await upload("image/svg+xml", SVG);
    expect(await icons.refreshGroupIcon("halloy", { github: github("https://halloy.example/"), fetcher: sites().fetcher })).toBe(true);
    expect(website()).toBe("https://halloy.example");
    expect((await app.request("/api/groups/halloy/icon")).headers.get("Content-Type")).toBe("image/svg+xml");
  });

  test("an address on another site is never handed to a browser, and deleting the group drops the icon", async () => {
    await make();
    db.query("UPDATE channel_groups SET icon_url = 'https://avatars.githubusercontent.com/u/1?v=4' WHERE slug = 'halloy'").run();
    expect(((await (await adminCall("GET", "/api/admin/groups", undefined)).json()) as any).groups[0].iconUrl).toBe("");
    await icons.refreshGroupIcon("halloy", { github: github("https://halloy.example"), fetcher: sites().fetcher });
    expect(db.query("SELECT COUNT(*) AS n FROM uploads").get()).toEqual({ n: 1 });
    await adminCall("DELETE", "/api/admin/groups/halloy");
    expect(db.query("SELECT COUNT(*) AS n FROM uploads").get()).toEqual({ n: 0 });
    expect((await app.request("/api/groups/halloy/icon")).status).toBe(404);
  });
});

describe("in the client", () => {
  const ui: any = { account: "eve", activeThread: null, agentProfiles: {}, channel: "#lobby", channelDetails: [], channelOrder: [], direct: false, directs: [], mutedRooms: [], notesOpen: false, openRooms: {}, pendingDmVersion: 0, roomLabel: "", starred: [], collapsedGroups: [], avatarStatusLabel: () => "", channels: [{ conversationId: "id-1", kind: "room", wireTarget: "#halloy-general" }], channelGroups: [] };
  const lists = createSidebarLists({ state: { authorized: ui.channels, scope: null } as any, ui, pendingDirectRows: () => [], applyUnreadChrome: () => {}, menus: () => ({}) as any });
  const group = (iconUrl?: unknown) => ({ slug: "halloy", name: "Halloy", description: "", repo: "", memberCount: 1, iconUrl, channels: [{ channel: "#halloy-general", name: "general", heading: "", link: "" }] });

  test("no icon means the GitHub mark, and only this instance's address is ever an image", async () => {
    for (const none of [undefined, "", "https://halloy.example/favicon.ico", "//evil.example/x.png", "/api/groups/halloy/icon/../../x", "javascript:alert(1)", 7]) expect(lists.groupIconUrl(group(none))).toBe("");
    expect(lists.groupIconUrl(group("/api/groups/halloy/icon?v=1234"))).toBe("/api/groups/halloy/icon?v=1234");
    expect(lists.groupIconUrl(null)).toBe("");
    ui.channelGroups = [group()];
    expect(lists.groupSections()[0]).toMatchObject({ name: "Halloy", iconUrl: "" });
    ui.channelGroups = [group("/api/groups/halloy/icon?v=5")];
    expect(lists.groupSections()[0]!.iconUrl).toBe("/api/groups/halloy/icon?v=5");

    // The header draws the mark when there is no icon, decorative either way, and its name is untouched.
    const shell = await Bun.file(new URL("../public/index.html", import.meta.url)).text();
    const header = shell.slice(shell.indexOf("group in groupSections()"), shell.indexOf("group in groupSections()") + 2500);
    expect(header).toContain('<span class="group-icon small" aria-hidden="true"><img x-show="groupIconUrl(group)" :src="groupIconUrl(group) || null" alt=""');
    expect(header).toContain('<svg class="group-icon-mark" x-show="!groupIconUrl(group)"');
    expect(header).toContain('<span x-text="group.name"></span>');
    expect(shell).not.toMatch(/<img[^>]+src="https:\/\/(?:[a-z0-9.-]*github|avatars)/);
  });
});
