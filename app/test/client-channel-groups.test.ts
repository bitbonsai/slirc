import { expect, test } from "bun:test";
import { createSidebarLists } from "@client/features/sidebar-lists.ts";
import { badgeSnippet, createChannelsPage, groupSubtitle } from "@client/channels-page.ts";
import { pickMatches, repoPickerComponent } from "@client/repo-picker.ts";

const room = (wireTarget: string) => ({ conversationId: `id-${wireTarget.slice(1)}`, kind: "room" as const, wireTarget });
const halloy = {
  slug: "halloy", name: "Halloy", description: "An IRC client", repo: "squidowl/halloy", memberCount: 3,
  channels: [
    { channel: "#halloy-general", name: "general", heading: "General chat about squidowl/halloy.", link: "https://github.com/squidowl/halloy" },
    { channel: "#halloy-issues", name: "issues", heading: "Issues from squidowl/halloy, posted here as they change.", link: "https://github.com/squidowl/halloy/issues" },
    { channel: "#halloy-prs", name: "prs", heading: "", link: "" },
  ],
};

function sidebar(overrides: Record<string, unknown> = {}) {
  const ui: any = {
    account: "eve", activeThread: null, agentProfiles: {}, channel: "#lobby", channelDetails: [], channelOrder: [], direct: false, directs: [], mutedRooms: [],
    openRooms: {}, pendingDmVersion: 0, roomLabel: "", starred: [], collapsedGroups: [], avatarStatusLabel: () => "",
    channels: [room("#lobby"), room("#halloy-issues"), room("#halloy-general")], channelGroups: [halloy], ...overrides,
  };
  const lists = createSidebarLists({ state: { authorized: ui.channels, scope: null } as any, ui, pendingDirectRows: () => [], applyUnreadChrome: () => {}, menus: () => ({}) as any });
  return { ui, lists };
}

test("joined group channels sit under the group, in its order, without the prefix", () => {
  const { lists } = sidebar();
  expect(lists.channelList().map((item) => item.wireTarget)).toEqual(["#lobby"]);
  expect(lists.groupSections()).toEqual([{ slug: "halloy", name: "Halloy", iconUrl: "", canManage: false, open: true, rows: [
    { conversationId: "id-halloy-general", wireTarget: "#halloy-general", label: "general" },
    { conversationId: "id-halloy-issues", wireTarget: "#halloy-issues", label: "issues" },
  ] }]);
});

test("a group nobody joined shows no header, and a starred row stays in Starred", () => {
  expect(sidebar({ channels: [room("#lobby")] }).lists.groupSections()).toEqual([]);
  const { lists } = sidebar({ starred: ["id-halloy-general"] });
  expect(lists.groupSections()[0]!.rows.map((row) => row.label)).toEqual(["issues"]);
});

test("collapsing is kept by slug", () => {
  const { ui, lists } = sidebar();
  lists.toggleGroup("halloy");
  expect(ui.collapsedGroups).toEqual(["halloy"]);
  expect(lists.groupSections()[0]!.open).toBe(false);
  lists.toggleGroup("halloy");
  expect(ui.collapsedGroups).toEqual([]);
});

test("the open group channel shows its heading and link; other places show none", () => {
  const { ui, lists } = sidebar({ channel: "#halloy-issues" });
  expect(lists.channelHeading()).toEqual({ heading: "Issues from squidowl/halloy, posted here as they change.", link: "https://github.com/squidowl/halloy/issues", label: "github.com/squidowl/halloy/issues", mark: "github", iconUrl: "" });
  expect(lists.headerSubtitle()).toBe("Issues from squidowl/halloy, posted here as they change.");
  ui.channel = "#lobby";
  expect(lists.channelHeading()).toEqual({ heading: "", link: "", label: "", mark: "external", iconUrl: "" });
  ui.channel = "#halloy-issues"; ui.direct = true;
  expect(lists.channelHeading().link).toBe("");
});

test("the browse row names channels and members", () => {
  expect(groupSubtitle(halloy)).toBe("An IRC client · 3 channels · 3 members");
  expect(groupSubtitle({ description: "", memberCount: 1, channels: [halloy.channels[0]!] })).toBe("1 channel · 1 member");
});

function page(channels = [room("#lobby")]) {
  const calls: { path: string; method: string; headers: any }[] = [];
  const opened: string[] = [], parted: string[][] = [];
  let connected = 0;
  let answer: Response = Response.json({});
  const saved = Object.getOwnPropertyDescriptor(globalThis, "fetch");
  Object.defineProperty(globalThis, "fetch", { configurable: true, value: async (path: string, init?: RequestInit) => {
    calls.push({ path, method: init?.method || "GET", headers: init?.headers });
    return answer;
  } });
  const view = createChannelsPage((value) => value, {
    core: { authenticated: true, account: "eve", channels },
    session: { scope: () => ({ instance: "https://slirc.example.test", account: "eve", accountId: "eve-id" }), key: () => "eve-id", stopped: () => false, signingOut: () => false },
    connect: async () => { connected += 1; },
    openRoom: (target) => { opened.push(target); },
    part: (left) => { parted.push(left); },
  });
  return { view, calls, opened, parted, connected: () => connected, respond: (next: Response) => { answer = next; },
    restore: () => { if (saved) Object.defineProperty(globalThis, "fetch", saved); else Reflect.deleteProperty(globalThis, "fetch"); } };
}

test("Join posts once, re-reads access and opens the first channel", async () => {
  const env = page();
  try {
    expect(env.view.groupJoined(halloy)).toBe(false);
    env.respond(Response.json({ slug: "halloy", channels: ["#halloy-general", "#halloy-issues"] }));
    await env.view.joinGroup(halloy);
    expect(env.calls).toEqual([{ path: "/api/groups/halloy/join", method: "POST", headers: { "Content-Type": "application/json", "X-Slirc-Groups": "1" } }]);
    expect(env.connected()).toBe(1);
    expect(env.opened).toEqual(["#halloy-general"]);
    expect(env.parted).toEqual([]);
    expect(env.view.groupBusy).toBe("");
  } finally { env.restore(); }
});

test("Leave group parts every channel it left; a refusal shows the error and changes nothing", async () => {
  const env = page([room("#lobby"), room("#halloy-general")]);
  try {
    expect(env.view.groupJoined(halloy)).toBe(true);
    env.respond(Response.json({ slug: "halloy", channels: ["#halloy-general", "#halloy-issues"] }));
    await env.view.leaveGroup(halloy);
    expect(env.calls[0]).toMatchObject({ path: "/api/groups/halloy/membership", method: "DELETE" });
    expect(env.parted).toEqual([["#halloy-general", "#halloy-issues"]]);
    expect(env.connected()).toBe(1);
    expect(env.opened).toEqual([]);

    env.respond(Response.json({ error: "group not found" }, { status: 404 }));
    await env.view.joinGroup(halloy);
    expect(env.view.groupError).toBe("group not found");
    expect(env.connected()).toBe(1);
  } finally { env.restore(); }
});

import { cleanPeekGroup, groupPath, saveJoinIntent, takeJoinIntent } from "@client/peek.ts";

test("/#<slug>-general and legacy /g/<slug> identify a group page", () => {
  expect(groupPath("/", "#halloy-general")).toBe("halloy");
  expect(groupPath("/", "#My-Proj-General")).toBe("my-proj");
  expect(groupPath("/g/halloy")).toBe("halloy");
  expect(groupPath("/g/My-Proj/")).toBe("my-proj");
  for (const path of ["/g", "/g/", "/g/a", "/g/-ab", "/g/a/b", "/group/halloy", "/halloy"]) expect(groupPath(path)).toBe("");
  for (const hash of ["", "#", "#general", "#a-general", "#-ab-general", "#halloy-issues", "#halloy"]) expect(groupPath("/", hash)).toBe("");
  expect(groupPath("/other", "#halloy-general")).toBe("");
  expect(cleanPeekGroup({ slug: "halloy", name: "Halloy", channels: [{ channel: "#halloy-general", name: "general" }, { nope: 1 }], preview: "#halloy-general" }))
    .toEqual({ slug: "halloy", name: "Halloy", description: "", repo: "", website: "", iconUrl: "", readmeVersion: 0, preview: "#halloy-general", channels: [{ channel: "#halloy-general", name: "general", heading: "", link: "" }] });
  expect(cleanPeekGroup({ slug: "halloy" })).toBeNull();
});

test("a Join pressed signed out is remembered once, for an hour", () => {
  const store = new Map<string, string>();
  const saved = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => { store.set(key, value); }, removeItem: (key: string) => { store.delete(key); } } });
  try {
    expect(takeJoinIntent()).toBe("");
    saveJoinIntent("halloy", 1_000);
    expect(takeJoinIntent(2_000)).toBe("halloy");
    expect(takeJoinIntent(2_000)).toBe("");
    saveJoinIntent("halloy", 1_000);
    expect(takeJoinIntent(1_000 + 61 * 60_000)).toBe("");
    store.set("slirc-join-group", JSON.stringify({ slug: "../x", at: 1_000 }));
    expect(takeJoinIntent(2_000)).toBe("");
  } finally { if (saved) Object.defineProperty(globalThis, "localStorage", saved); else Reflect.deleteProperty(globalThis, "localStorage"); }
});

test("arriving signed in opens the group, joins it when asked, or shows the list", async () => {
  const browsed: string[] = [];
  const make = (channels = [room("#lobby")]) => {
    const env = page(channels);
    const view = createChannelsPage((value) => value, {
      core: { authenticated: true, account: "eve", channels, channelGroups: [halloy] },
      session: { scope: () => ({ instance: "https://slirc.example.test", account: "eve", accountId: "eve-id" }), key: () => "eve-id", stopped: () => false, signingOut: () => false },
      connect: async () => {}, openRoom: (target) => { env.opened.push(target); }, browse: () => { browsed.push("channels"); },
    });
    return { env, view };
  };
  const member = make([room("#halloy-issues")]);
  try { member.view.openGroup("halloy", false); expect(member.env.opened).toEqual(["#halloy-issues"]); expect(member.env.calls).toEqual([]); } finally { member.env.restore(); }

  const visitor = make();
  try {
    visitor.view.openGroup("halloy", false);
    expect(browsed).toEqual(["channels"]);
    visitor.view.openGroup("nope", true);
    expect(visitor.env.calls).toEqual([]);
    visitor.env.respond(Response.json({ slug: "halloy", channels: ["#halloy-general"] }));
    visitor.view.openGroup("halloy", true);
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(visitor.env.calls[0]).toMatchObject({ path: "/api/groups/halloy/join", method: "POST" });
    expect(visitor.env.opened).toEqual(["#halloy-general"]);
  } finally { visitor.env.restore(); }
});

test("Connect a GitHub repo leaves only for GitHub's app page, and shows what came back", async () => {
  const env = page();
  const left: string[] = [];
  try {
    env.respond(Response.json({ url: "https://github.com/login/oauth/authorize?client_id=x&state=abc" }));
    await env.view.connectRepo((url) => { left.push(url); });
    expect(env.calls).toEqual([{ path: "/api/github/connect", method: "POST", headers: { "Content-Type": "application/json", "X-Slirc-Groups": "1" } }]);
    expect(left).toEqual(["https://github.com/login/oauth/authorize?client_id=x&state=abc"]);

    env.respond(Response.json({ result: { ok: false, message: "Forks can't be connected. Connect the original repository." } }));
    await env.view.loadConnectResult();
    expect(env.view.connectError).toBe("Forks can't be connected. Connect the original repository.");
    expect(env.view.connectBusy).toBe(false);
    env.respond(Response.json({ result: { ok: true, message: "acme/rocket is connected." } }));
    await env.view.loadConnectResult();
    expect([env.view.connectNote, env.view.connectError]).toEqual(["acme/rocket is connected.", ""]);

    env.respond(Response.json({ url: "https://evil.example/login/oauth/authorize?x" }));
    await env.view.connectRepo((url) => { left.push(url); });
    expect(left).toHaveLength(1);
    expect(env.view.connectError).toBe("Could not start the connection.");
  } finally { env.restore(); }
});

const row = (name: string, on: boolean, extra: Record<string, unknown> = {}) => ({ name, channel: `#halloy-${name}`, on, heading: `Default ${name}.`, link: "", defaultHeading: `Default ${name}.`, defaultLink: "", written: false, ...extra });
const managed = (rows: ReturnType<typeof row>[]) => ({ group: { slug: "halloy", name: "Halloy", channels: rows } });

function managePage(answers: (path: string, init: RequestInit) => Response) {
  const sent: { path: string; method: string; body: unknown }[] = [];
  const opened: string[] = [];
  let connected = 0;
  const saved = Object.getOwnPropertyDescriptor(globalThis, "fetch");
  Object.defineProperty(globalThis, "fetch", { configurable: true, value: async (path: string, init: RequestInit = {}) => {
    sent.push({ path, method: init.method || "GET", body: init.body ? JSON.parse(String(init.body)) : undefined });
    return answers(path, init);
  } });
  const view = createChannelsPage((value) => value, {
    core: { authenticated: true, account: "ada", channels: [room("#lobby")] },
    session: { scope: () => ({ instance: "https://slirc.example.test", account: "ada", accountId: "ada-id" }), key: () => "ada-id", stopped: () => false, signingOut: () => false },
    connect: async () => { connected += 1; },
    openRoom: (target) => { opened.push(target); },
  });
  return { view, sent, opened, connected: () => connected,
    restore: () => { if (saved) Object.defineProperty(globalThis, "fetch", saved); else Reflect.deleteProperty(globalThis, "fetch"); } };
}

test("a switch sends the opposite state once and re-reads access; a refusal keeps the list and shows why", async () => {
  let refuse = false;
  const env = managePage((_path, init) => {
    if (!init.method) return Response.json(managed([row("general", true), row("issues", true)]));
    if (refuse) return Response.json({ error: "#halloy-issues already exists and belongs to someone else. Ask an admin." }, { status: 409 });
    return Response.json(managed([row("general", true), row("issues", false)]));
  });
  try {
    await env.view.openManage({ ...halloy, canManage: true });
    expect(env.view.manage!.channels.map((item) => item.on)).toEqual([true, true]);

    await env.view.toggleChannel(env.view.manage!.channels[1]!);
    expect(env.sent.at(-1)).toEqual({ path: "/api/groups/halloy/channels/issues", method: "PUT", body: { on: false } });
    expect(env.view.manage!.channels[1]!.on).toBe(false);
    expect(env.connected()).toBe(1);

    refuse = true;
    await env.view.toggleChannel(env.view.manage!.channels[1]!);
    expect(env.sent.at(-1)!.body).toEqual({ on: true });
    expect(env.view.manage!.channels[1]!.on).toBe(false);
    expect(env.view.manageError).toContain("belongs to someone else");
    expect(env.connected()).toBe(1);
    expect(env.view.manageBusy).toBe("");
  } finally { env.restore(); }
});

test("Save headings sends only the channels that changed, and clearing a written one sends it empty", async () => {
  const env = managePage((path, init) => {
    if (!init.method) return Response.json(managed([row("general", true), row("feedback", true, { heading: "Ideas here.", written: true }), row("issues", false)]));
    return Response.json(managed([row("general", true), row("feedback", true), row("issues", false)]));
  });
  try {
    await env.view.openManage({ ...halloy, canManage: true });
    env.view.openHeadings();

    expect(env.view.drafts).toEqual({ general: { heading: "", link: "" }, feedback: { heading: "Ideas here.", link: "" } });

    env.view.drafts.feedback!.heading = "  ";
    await env.view.saveHeadings();
    expect(env.sent.filter((call) => call.method === "PATCH")).toEqual([{ path: "/api/groups/halloy/channels/feedback", method: "PATCH", body: { heading: "", link: "" } }]);
    expect(env.view.headingsOpen).toBe(false);
    expect(env.view.manage!.channels[1]!.written).toBe(false);
  } finally { env.restore(); }
});

test("Add channel from sidebar sends PUT with on:true, closes dialog, refreshes and opens the new channel; refusal keeps input and shows why", async () => {
  let refuse = false;
  const env = managePage((_path, init) => {
    if (!init.method) return Response.json(managed([row("general", true)]));
    if (refuse) return Response.json({ error: "A project can have up to 12 channels." }, { status: 409 });
    return Response.json(managed([row("general", true), row("dev", true, { heading: "", defaultHeading: "" })]));
  });
  try {
    env.view.openAddChannel(halloy);
    env.view.newGroupChannel = " #Dev ";
    await env.view.addGroupChannel();
    expect(env.sent.at(-1)).toEqual({ path: "/api/groups/halloy/channels/dev", method: "PUT", body: { on: true } });
    expect(env.view.addChannelGroup).toBeNull();
    expect(env.view.newGroupChannel).toBe("");
    expect(env.opened).toContain("#halloy-dev");
    expect(env.connected()).toBe(1);

    refuse = true;
    env.view.openAddChannel(halloy);
    env.view.newGroupChannel = "extra";
    await env.view.addGroupChannel();
    expect(env.view.addChannelGroup?.slug).toBe("halloy");
    expect(env.view.newGroupChannel).toBe("extra");
    expect(env.view.addChannelError).toBe("A project can have up to 12 channels.");
    expect(env.connected()).toBe(1);
  } finally { env.restore(); }
});

test("the badge snippet uses our dark SVG and links to the project's #general", () => {
  expect(badgeSnippet("https://slirc.example", "halloy")).toBe("[![Chat on Slirc](https://slirc.example/api/groups/halloy/badge)](https://slirc.example/#halloy-general)");
  expect(badgeSnippet("https://slirc.example", "halloy", "html")).toBe('<a href="https://slirc.example/#halloy-general"><img src="https://slirc.example/api/groups/halloy/badge" alt="Chat on Slirc"></a>');
});

const repos = Array.from({ length: 150 }, (_, n) => ({ name: `repo-${n}`, fullName: `mauricio/repo-${n}`, description: n === 42 ? "The vault server" : "", pushedAt: "" }));

test("matching keeps the server's order, every typed word must match, and at most eight show", () => {
  expect(pickMatches(repos, "").map((repo) => repo.name)).toEqual(["repo-0", "repo-1", "repo-2", "repo-3", "repo-4", "repo-5", "repo-6", "repo-7"]);
  expect(pickMatches(repos, "repo-14").map((repo) => repo.name)).toEqual(["repo-14", "repo-140", "repo-141", "repo-142", "repo-143", "repo-144", "repo-145", "repo-146"]);
  expect(pickMatches(repos, "VAULT server").map((repo) => repo.name)).toEqual(["repo-42"]);
  expect(pickMatches(repos, "nothing like it")).toEqual([]);
});

test("the keyboard moves through matches, Enter picks then connects, Esc closes", async () => {
  const picked: string[] = [];
  const page = { connectPick: repos, connectBusy: false, connectLoading: "", pickRepo: async (repo: string) => { picked.push(repo); } };
  const picker = repoPickerComponent(page);
  const key = (name: string) => { const event = { key: name, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, stopPropagation() {} }; picker.keydown(event as never); return event; };
  picker.query = "repo-1"; picker.typed();
  expect([picker.open, picker.active]).toEqual([true, 0]);
  key("ArrowDown"); key("ArrowDown");
  expect(picker.active).toBe(2);
  key("ArrowUp"); key("ArrowUp"); key("ArrowUp");
  expect(picker.active).toBe(7);
  expect(key("Escape").defaultPrevented).toBe(true);
  expect(picker.open).toBe(false);
  key("ArrowDown");
  expect([picker.open, picker.active]).toEqual([true, 0]);
  key("Enter");
  expect([picker.chosen, picker.query, picker.open]).toEqual(["mauricio/repo-1", "mauricio/repo-1", false]);

  picker.query = "repo-2"; picker.typed();
  expect(picker.chosen).toBe("");
  key("Enter");
  expect(picker.chosen).toBe("mauricio/repo-2");
  key("Enter");
  expect(picked).toEqual(["mauricio/repo-2"]);

  page.connectBusy = true;
  picker.connect();
  expect(picked).toHaveLength(1);

  picker.active = 1;
  const option = picker.option(1, repos[5]!);
  expect([option.id, option[":class"](), option[":aria-selected"]()]).toEqual(["repo-picker-option-1", "active", "true"]);
  option["@mousedown.prevent"]();
  expect(picker.chosen).toBe("mauricio/repo-5");
});

test("back from GitHub, the page shows the loading line until the list arrives", async () => {
  const env = page();
  try {
    const answers = [Response.json({ result: null, pending: true }), Response.json({ result: null, pending: true }), Response.json({ result: { ok: false, message: "Pick the repository for your project.", pick: repos.slice(0, 3) } })];
    Object.defineProperty(globalThis, "fetch", { configurable: true, value: async () => answers.shift() });
    const seen: string[] = [];
    await env.view.loadConnectResult(async () => { seen.push(`${env.view.connectBusy} ${env.view.connectLoading}`); });
    expect(seen).toEqual(["true Loading your repositories from GitHub…", "true Loading your repositories from GitHub…"]);
    expect([env.view.connectBusy, env.view.connectLoading, env.view.connectPick.length]).toEqual([false, "", 3]);
  } finally { env.restore(); }
});

test("a refused pick keeps the list and says why", async () => {
  const env = page();
  try {
    env.view.connectPick = repos.slice(0, 3);
    env.respond(Response.json({ result: { ok: false, message: "mauricio/repo-1 needs a README before it can be connected." } }));
    await env.view.pickRepo("mauricio/repo-1");
    expect([env.view.connectPick.length, env.view.connectError, env.view.connectBusy, env.view.connectLoading]).toEqual([3, "mauricio/repo-1 needs a README before it can be connected.", false, ""]);
  } finally { env.restore(); }
});
