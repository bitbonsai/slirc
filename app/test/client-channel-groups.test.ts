import { expect, test } from "bun:test";
import { createSidebarLists } from "@client/features/sidebar-lists.ts";
import { badgeSnippet, createChannelsPage, groupSubtitle } from "@client/channels-page.ts";

// Channel groups in the client: which rows sit under a group header, what the header and heading
// show, and that Join and Leave group call the server, part what was left, then re-read access.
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
    notesOpen: false, openRooms: {}, pendingDmVersion: 0, roomLabel: "", starred: [], collapsedGroups: [], avatarStatusLabel: () => "",
    channels: [room("#lobby"), room("#halloy-issues"), room("#halloy-general")], channelGroups: [halloy], ...overrides,
  };
  const lists = createSidebarLists({ state: { authorized: ui.channels, scope: null } as any, ui, pendingDirectRows: () => [], applyUnreadChrome: () => {}, menus: () => ({}) as any });
  return { ui, lists };
}

test("joined group channels sit under the group, in its order, without the prefix", () => {
  const { lists } = sidebar();
  expect(lists.channelList().map((item) => item.wireTarget)).toEqual(["#lobby"]);
  expect(lists.groupSections()).toEqual([{ slug: "halloy", name: "Halloy", iconUrl: "", open: true, rows: [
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

// The public group page: its address, the payload it accepts, and the hand-over after sign-in.
import { cleanPeekGroup, groupPath, saveJoinIntent, takeJoinIntent } from "@client/peek.ts";

test("only /g/<slug> is a group page", () => {
  expect(groupPath("/g/halloy")).toBe("halloy");
  expect(groupPath("/g/My-Proj/")).toBe("my-proj");
  for (const path of ["/g", "/g/", "/g/a", "/g/-ab", "/g/a/b", "/group/halloy", "/halloy"]) expect(groupPath(path)).toBe("");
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

    // An address that is not GitHub's app page is never opened.
    env.respond(Response.json({ url: "https://evil.example/login/oauth/authorize?x" }));
    await env.view.connectRepo((url) => { left.push(url); });
    expect(left).toHaveLength(1);
    expect(env.view.connectError).toBe("Could not start the connection.");
  } finally { env.restore(); }
});

// Manage: the maintainer's five channels. The server answers every write with the group as it now is.
const row = (name: string, on: boolean, extra: Record<string, unknown> = {}) => ({ name, channel: `#halloy-${name}`, on, heading: `Default ${name}.`, link: "", defaultHeading: `Default ${name}.`, defaultLink: "", written: false, ...extra });
const managed = (rows: ReturnType<typeof row>[]) => ({ group: { slug: "halloy", name: "Halloy", channels: rows } });

function managePage(answers: (path: string, init: RequestInit) => Response) {
  const sent: { path: string; method: string; body: unknown }[] = [];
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
    openRoom: () => {},
  });
  return { view, sent, connected: () => connected,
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
    // A default starts empty, so its placeholder shows; a written heading starts as written. Off channels get no field.
    expect(env.view.drafts).toEqual({ general: { heading: "", link: "" }, feedback: { heading: "Ideas here.", link: "" } });

    env.view.drafts.feedback!.heading = "  ";
    await env.view.saveHeadings();
    expect(env.sent.filter((call) => call.method === "PATCH")).toEqual([{ path: "/api/groups/halloy/channels/feedback", method: "PATCH", body: { heading: "", link: "" } }]);
    expect(env.view.headingsOpen).toBe(false);
    expect(env.view.manage!.channels[1]!.written).toBe(false);
  } finally { env.restore(); }
});

test("the badge snippet asks shields.io for our endpoint and links to the project's page", () => {
  expect(badgeSnippet("https://slirc.example", "halloy")).toBe("[![Chat on Slirc](https://img.shields.io/endpoint?url=https%3A%2F%2Fslirc.example%2Fapi%2Fgroups%2Fhalloy%2Fbadge)](https://slirc.example/g/halloy)");
});

test("in the apps, Connect runs the sign-in sheet and finishes in the web view; a closed sheet does nothing", async () => {
  const env = page();
  try {
    env.respond(Response.json({ url: "https://github.com/login/oauth/authorize?client_id=x&state=s" }));
    const left: string[] = [];
    const sent: unknown[] = [];
    await env.view.connectRepo((url) => left.push(url), async (url) => { sent.push(url); return { code: "abc123", state: "s".repeat(24) }; });
    expect(sent).toEqual(["https://github.com/login/oauth/authorize?client_id=x&state=s"]);
    expect(left).toEqual([`/api/github/callback?code=abc123&state=${"s".repeat(24)}&in_app=1`]);
    // The page is leaving, so it stays busy; a fresh page starts free.
    env.view.connectBusy = false;
    env.respond(Response.json({ url: "https://github.com/login/oauth/authorize?client_id=x&state=s" }));
    await env.view.connectRepo((url) => left.push(url), async () => null);
    expect(left).toHaveLength(1);
    expect(env.view.connectBusy).toBe(false);
  } finally { env.restore(); }
});
