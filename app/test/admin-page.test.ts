// Admin page Refresh: it always reloads or says why it can't, and never stays on "Refreshing…".
import { afterEach, expect, test } from "bun:test";
import { createAdminPage, webhookChannelGroups } from "@client/admin-page.ts";
import { createAdminGroups } from "@client/admin-groups.ts";

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

function page(state: { scope?: { account: string } | null; key?: string; stopped?: boolean } = {}) {
  const live = { scope: { account: "ada" } as { account: string } | null, key: "ada", stopped: false, ...state };
  const core = { authenticated: true, account: "ada" };
  const session = { scope: () => live.scope, key: () => live.key, stopped: () => live.stopped, signingOut: () => false } as any;
  return { live, admin: createAdminPage((value) => value, { core, session }) };
}

const answer = (body: unknown) => { globalThis.fetch = (async () => Response.json(body)) as unknown as typeof fetch; };

test("Refresh with an ended session says so instead of doing nothing", async () => {
  answer({ status: null });
  const { admin } = page({ scope: null });
  await admin.load();
  expect(admin.loading).toBe(false);
  expect(admin.error).toBe("Your session has ended. Reload the page to see the status.");

  const stopped = page({ stopped: true }).admin;
  await stopped.load();
  expect(stopped.error).toContain("Reload the page");
});

test("a request whose session changed mid-flight still clears Refreshing…", async () => {
  answer({ status: null });
  const { live, admin } = page();
  const pending = admin.load();
  expect(admin.loading).toBe(true);
  live.key = "ada-reconnected";
  await pending;
  expect(admin.loading).toBe(false);
  expect(admin.loaded).toBe(false);

  live.key = "ada";
  await admin.load();
  expect(admin.loaded).toBe(true);
  expect(admin.error).toBe("");
});

// The Agents list: closed until asked for, and Remove all empties it in one request.
const agents = [
  { nick: "pi-ada", owner: "ada", name: "fixer", harness: "pi", status: "ready", channels: ["#vault"] },
  { nick: "pi-ben", owner: "ben", name: "builder", harness: "claude", status: "offline", channels: [] },
];

function agentPage() {
  const calls: { url: string; method: string; headers: Record<string, string> }[] = [];
  const buttons = { focus() { calls.push({ url: "focus", method: "", headers: {} }); }, isConnected: true } as any;
  globalThis.fetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    calls.push({ url: String(input), method: init.method || "GET", headers: { ...(init.headers as Record<string, string>) } });
    if (!init.method) return Response.json(agents);
    if (JSON.stringify(init.headers).includes("X-Slirc-Admin")) return Response.json({ removed: 2 });
    return Response.json({ error: "cross-site request refused" }, { status: 403 });
  }) as unknown as typeof fetch;
  return { calls, buttons, admin: page().admin };
}

test("Agents start collapsed, the toggle opens them, and Remove all asks first", async () => {
  const { calls, buttons, admin } = agentPage();
  await admin.loadAgents();
  expect(admin.agents.length).toBe(2);
  expect(admin.agentsOpen).toBe(false);

  admin.toggleAgents();
  expect(admin.agentsOpen).toBe(true);
  admin.toggleAgents();
  expect(admin.agentsOpen).toBe(false);

  admin.askRemoveAllAgents(buttons);
  expect(admin.removeAllOpen).toBe(true);
  admin.closeRemoveAllAgents();
  expect(admin.removeAllOpen).toBe(false);
  await Promise.resolve();
  expect(calls.at(-1)?.url).toBe("focus"); // Cancel puts focus back on the Remove all button
  expect(calls.filter((call) => call.method === "DELETE")).toEqual([]); // nothing is removed until it is confirmed
});

test("Remove all sends one guarded request and clears the list", async () => {
  const { calls, admin } = agentPage();
  await admin.loadAgents();
  admin.askRemoveAllAgents({ focus() {}, isConnected: true } as any);
  await admin.confirmRemoveAllAgents();
  expect(admin.agents).toEqual([]);
  expect(admin.removeAllOpen).toBe(false);
  expect(admin.removingAll).toBe(false);
  expect(admin.agentsError).toBe("");
  const write = calls.filter((call) => call.method === "DELETE");
  expect(write.length).toBe(1);
  expect(write[0]!.url).toBe("/api/admin/agents");
  expect(write[0]!.headers).toEqual({ "Content-Type": "application/json", "X-Slirc-Admin": "1" });
});

test("a failed Remove all keeps the list, the dialog and the error", async () => {
  const { admin } = agentPage();
  await admin.loadAgents();
  globalThis.fetch = (async () => Response.json({ error: "Ergo refused: #vault" }, { status: 500 })) as unknown as typeof fetch;
  admin.askRemoveAllAgents({ focus() {}, isConnected: true } as any);
  await admin.confirmRemoveAllAgents();
  expect(admin.agentsError).toBe("Ergo refused: #vault");
  expect(admin.agents.length).toBe(2);
  expect(admin.removeAllOpen).toBe(true);
  expect(admin.removingAll).toBe(false);

  admin.reset();
  expect(admin.agentsOpen).toBe(false);
  expect(admin.removeAllOpen).toBe(false);
});

test("the Agents section offers Remove all", async () => {
  const html = await Bun.file(new URL("../partials/agents-page.html", import.meta.url)).text();
  expect(html).toContain("adminStatus.askRemoveAllAgents($el)");
  expect(html).toContain('aria-labelledby="admin-agents-remove-all-title"');
});

// Removing a webhook asks first: its URL is the only way to post, so one stray click should not kill it.
const hooks = [{ id: "h1", channel: "#alerts", label: "Sentry", lastUsedAt: null }];

function hookPage() {
  const calls: { url: string; method: string; headers: Record<string, string> }[] = [];
  const focusCalls: string[] = [];
  const buttons = { focus() { focusCalls.push("focus"); }, isConnected: true } as any;
  globalThis.fetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    calls.push({ url: String(input), method: init.method || "GET", headers: { ...(init.headers as Record<string, string>) } });
    if (!init.method) return Response.json({ webhooks: hooks, channels: ["#alerts"] });
    return Response.json({});
  }) as unknown as typeof fetch;
  return { calls, focusCalls, buttons, admin: page().admin };
}

test("Remove on a webhook asks first, and Cancel puts focus back on it", async () => {
  const { calls, focusCalls, buttons, admin } = hookPage();
  await admin.loadHooks();
  expect(admin.hooks.length).toBe(1);

  admin.askRemoveHook(hooks[0]!, buttons);
  expect(admin.hookRemoveTarget?.id).toBe("h1");
  admin.closeRemoveHook();
  expect(admin.hookRemoveTarget).toBe(null);
  await Promise.resolve();
  expect(focusCalls).toEqual(["focus"]);
  expect(calls.filter((call) => call.method === "DELETE")).toEqual([]); // nothing is removed until it is confirmed
});

test("confirming Remove sends one guarded request and closes the dialog", async () => {
  const { calls, buttons, admin } = hookPage();
  await admin.loadHooks();
  admin.askRemoveHook(hooks[0]!, buttons);
  await admin.confirmRemoveHook();
  expect(admin.hookRemoveTarget).toBe(null);
  expect(admin.hookBusy).toBe("");
  expect(admin.hooksError).toBe("");
  const write = calls.filter((call) => call.method === "DELETE");
  expect(write.length).toBe(1);
  expect(write[0]!.url).toBe("/api/webhooks/h1");
  expect(write[0]!.headers).toEqual({ "Content-Type": "application/json", "X-Slirc-Webhooks": "1" });
});

test("a failed Remove keeps the hook, the dialog and the error", async () => {
  const { buttons, admin } = hookPage();
  await admin.loadHooks();
  globalThis.fetch = (async () => Response.json({ error: "Ergo refused: #alerts" }, { status: 500 })) as unknown as typeof fetch;
  admin.askRemoveHook(hooks[0]!, buttons);
  await admin.confirmRemoveHook();
  expect(admin.hooksError).toBe("Ergo refused: #alerts");
  expect(admin.hooks.length).toBe(1);
  expect(admin.hookRemoveTarget?.id).toBe("h1");
  expect(admin.hookBusy).toBe("");
});

test("the webhook Remove dialog is a native dialog that traps Tab and asks first", async () => {
  const html = await Bun.file(new URL("../partials/admin-page.html", import.meta.url)).text();
  expect(html).toContain("adminStatus.askRemoveHook(hook, $el)");
  expect(html).toContain('aria-labelledby="admin-hook-remove-title"');
  expect(html).toContain('id="admin-hook-remove-title"');
  expect(html).toContain("adminStatus.hookRemoveTarget");
  expect(html).toContain('x-on:keydown="adminStatus.dialogKeydown($event)"');
  expect(html).not.toContain('x-on:click="adminStatus.removeHook(');
});

// Admin shows one page at a time: desktop opens on General, a phone on the list of pages.
test("desktop opens on General, a phone on the list, and reset clears the page", () => {
  answer({ status: null });
  const session = { scope: () => ({ account: "ada" }), key: () => "ada", stopped: () => false, signingOut: () => false } as any;
  const desktop = createAdminPage((value) => value, { core: { authenticated: true, account: "ada", isDesktop: true }, session });
  desktop.open();
  expect(desktop.page).toBe("general");
  expect(desktop.pageTitle()).toBe("General");

  desktop.page = "bots";
  desktop.open(); // a reconnect reopens the page without moving the admin off it
  expect(desktop.page).toBe("bots");
  expect(desktop.pageTitle()).toBe("Bots & webhooks");
  desktop.reset();
  expect(desktop.page).toBe("");

  const { admin: phone } = page();
  phone.open();
  expect(phone.page).toBe("");
  expect(phone.pageTitle()).toBe("Admin");
});

test("the phone list says what each page holds once it has loaded", async () => {
  const { admin } = page();
  expect(admin.pageSummary("bots")).toBe("");
  admin.botsLoaded = true; admin.hooksLoaded = true;
  admin.bots = [{ nick: "deploy", lastSeen: null }];
  expect(admin.pageSummary("bots")).toBe("1 bot, 0 webhooks");
  admin.groups.loaded = true;
  expect(admin.pageSummary("groups")).toBe("No groups yet");
  admin.groups.list = [{ status: "pending" }, { status: "active" }] as any;
  expect(admin.pageSummary("groups")).toBe("1 waiting for approval");
});

test("every section belongs to one page, and the menu and the phone list reach each page", async () => {
  const html = await Bun.file(new URL("../partials/admin-page.html", import.meta.url)).text();
  const pages: Record<string, string> = { "admin-status": "status", "admin-branding": "general", "admin-calls": "general", "admin-webhooks": "bots", "admin-bots": "bots", "admin-groups": "groups" };
  for (const [id, name] of Object.entries(pages)) expect(html).toMatch(new RegExp(`id="${id}"[^>]*x-show="page === '${name}'`));
  for (const name of new Set(Object.values(pages))) {
    expect(html).toContain(`:class="{ active: page === '${name}' }"`);
    expect(html).toContain(`x-on:click="page = '${name}'"><span class="mobile-row-main">`);
  }
  expect(html).toContain("x-show=\"page === 'general' && !workspace.logo\"");
  expect(html).not.toContain("admin-agents");
});

test("everyone's agents sit on the Agents page, for admins only", async () => {
  const html = await Bun.file(new URL("../partials/agents-page.html", import.meta.url)).text();
  expect(html).toContain('id="admin-agents" aria-labelledby="admin-agents-title" x-show="isAdmin"');
  expect(html).toContain("adminStatus.loadAgents()");
  expect(html).toContain('aria-labelledby="admin-agent-remove-title"');
});

// Groups shows its list, or one form in the list's place: a new group or the one being edited.
test("New group and Edit replace the Groups list, and saving or Back returns to it", async () => {
  const halloy = { slug: "halloy", name: "Halloy", status: "active", channels: [] };
  const sent: { url: string; method: string; body?: unknown }[] = [];
  const request = async (url: string, init: RequestInit) => {
    sent.push({ url, method: init.method ?? "GET", body: init.body });
    if (init.method === "POST") return { group: { slug: "zed", name: "Zed", status: "active", channels: [] } };
    if (init.method === "PATCH") return { group: { ...halloy, name: "Halloy IRC" } };
    return { groups: [halloy] };
  };
  const groups = createAdminGroups((value) => value, { request, refresh() {} });
  await groups.load();
  expect(groups.view()).toBe("");

  groups.openNew();
  expect(groups.view()).toBe("new");
  expect(groups.crumb()).toBe("New group");
  groups.back();
  expect(groups.view()).toBe("");

  groups.openNew();
  groups.name = "Zed"; groups.slug = "zed";
  await groups.create();
  expect(groups.view()).toBe(""); // a created group lands back on the list

  groups.openEdit(groups.list[0]!);
  expect(groups.view()).toBe("halloy");
  expect(groups.crumb()).toBe("Halloy");
  groups.edit.name = "Halloy IRC";
  groups.edit.description = "A fast\nIRC client. ";
  await groups.saveEdit(groups.list[0]!);
  expect(groups.view()).toBe("");
  const patch = sent.find((call) => call.method === "PATCH" && call.url.endsWith("/halloy"));
  expect(JSON.parse(String(patch?.body))).toEqual({ name: "Halloy IRC", description: "A fast IRC client.", repo: "", website: "" });
});

test("approve sends the ticked channels, all five by default", async () => {
  const pending = { slug: "halloy", name: "Halloy", status: "pending", channels: [] };
  const bodies: unknown[] = [];
  const request = async (_url: string, init: RequestInit) => {
    if (init.method === "POST") { bodies.push(JSON.parse(String(init.body))); return { group: pending }; }
    return { groups: [pending] };
  };
  const groups = createAdminGroups((value) => value, { request, refresh() {} });
  await groups.load();
  const group = groups.list[0]!;
  expect(groups.picked(group)).toEqual(["general", "feedback", "issues", "prs", "discussions"]);
  groups.togglePick(group, "prs");
  groups.togglePick(group, "discussions");
  groups.togglePick(group, "prs");
  await groups.approve(group);
  expect(bodies).toEqual([{ channels: ["general", "feedback", "issues", "prs"] }]);
  for (const name of ["general", "feedback", "issues", "prs"]) groups.togglePick(group, name);
  await groups.approve(group);
  expect(bodies).toHaveLength(1);
  expect(groups.error).toBe("Pick at least one channel.");
});

test("a failed save keeps the form open with its error", async () => {
  const halloy = { slug: "halloy", name: "Halloy", status: "active", channels: [] };
  const request = async (_url: string, init: RequestInit) => {
    if (init.method === "PATCH" || init.method === "POST") throw new Error("That short name is taken.");
    return { groups: [halloy] };
  };
  const groups = createAdminGroups((value) => value, { request, refresh() {} });
  await groups.load();
  groups.openEdit(groups.list[0]!);
  await groups.saveEdit(groups.list[0]!);
  expect(groups.view()).toBe("halloy");
  expect(groups.error).toBe("That short name is taken.");

  groups.openNew();
  expect(groups.error).toBe("");
  groups.name = "Zed"; groups.slug = "halloy";
  await groups.create();
  expect(groups.view()).toBe("new");
});

test("the Groups list has New group and no form, and each form sits under a back link", async () => {
  const html = await Bun.file(new URL("../partials/admin-page.html", import.meta.url)).text();
  expect(html).toContain('x-on:click="adminStatus.groups.openNew()">New group</button>');
  expect(html).toContain('x-on:click="adminStatus.groups.back()"');
  expect(html).toContain('x-text="adminStatus.groups.crumb()"');
  expect(html).toContain('<template x-if="adminStatus.groups.creating">');
  expect(html).toContain('x-show="adminStatus.groups.loaded && !adminStatus.groups.view()"');
  expect(html).not.toContain("toggleEdit");
});

// The saved call provider carries an Active tag inside the picker, and the tag goes while another is picked.
test("Calls marks the saved provider Active in the picker, not beside the heading", async () => {
  const html = await Bun.file(new URL("../partials/admin-page.html", import.meta.url)).text();
  expect(html).toContain('x-show="adminStatus.callProvider === adminStatus.savedCallProvider && adminStatus.savedCallLabel()"');
  expect(html).toContain('<span class="admin-calls-tag">Active</span>');
  expect(html).toContain('aria-describedby="admin-calls-active"');
  expect(html).not.toContain("'Active: '");
});

test("a group row keeps Edit and puts the rest in one menu, with an icon upload", async () => {
  const html = await Bun.file(new URL("../partials/admin-page.html", import.meta.url)).text();
  const menu = html.slice(html.indexOf('<details class="row-menu"'), html.indexOf("</details>", html.indexOf('<details class="row-menu"')));
  for (const item of ["Upload icon", "Remove icon", "'Suspend' : 'Activate'", ">Export</a>", ">Delete</button>"]) expect(menu).toContain(item);
  expect(menu).toContain('accept=".svg,.png,.jpg,.jpeg,.webp,image/svg+xml,image/png,image/jpeg,image/webp"');
  expect(menu).toContain("adminStatus.groups.uploadIcon(group, $event)");
  expect(html).not.toContain("Refresh icon");
});

test("Upload icon sends the file once and refuses a wrong type or an oversized file before sending", async () => {
  const halloy = { slug: "halloy", name: "Halloy", status: "active", channels: [] };
  const sent: { url: string; method: string; body: any }[] = [];
  const request = async (url: string, init: RequestInit) => {
    if (init.method) sent.push({ url, method: init.method, body: init.body ? JSON.parse(String(init.body)) : null });
    return init.method ? { group: { ...halloy, iconUploaded: init.method === "POST" } } : { groups: [halloy] };
  };
  const groups = createAdminGroups((value) => value, { request, refresh() {} });
  await groups.load();
  const pick = (file: File) => ({ target: { files: [file], value: "x" } }) as unknown as Event;

  await groups.uploadIcon(groups.list[0]!, pick(new File(["<svg/>"], "mark.svg", { type: "image/svg+xml" })));
  expect(sent).toEqual([{ url: "/api/admin/groups/halloy/icon", method: "POST", body: { mime: "image/svg+xml", data: btoa("<svg/>") } }]);
  expect(groups.list[0]!.iconUploaded).toBe(true);

  await groups.uploadIcon(groups.list[0]!, pick(new File(["x"], "notes.txt", { type: "text/plain" })));
  expect(groups.error).toBe("Use an SVG, PNG, JPEG or WebP image.");
  await groups.uploadIcon(groups.list[0]!, pick(new File([new Uint8Array(1024 * 1024 + 1)], "big.png", { type: "image/png" })));
  expect(groups.error).toBe("The icon must be under 1 MB.");
  expect(sent).toHaveLength(1);

  await groups.removeIcon(groups.list[0]!);
  expect(sent.at(-1)).toEqual({ url: "/api/admin/groups/halloy/icon", method: "DELETE", body: null });
  expect(groups.list[0]!.iconUploaded).toBe(false);
});

// The picker leads with the admin's own channels, and Open joins then shows the channel.
test("webhook channels group the admin's own first and default to one of them", async () => {
  expect(webhookChannelGroups(["#alerts", "#ops", "#zoo"], ["#zoo"])).toEqual([
    { label: "Your channels", channels: ["#zoo"] },
    { label: "Other channels", channels: ["#alerts", "#ops"] },
  ]);
  expect(webhookChannelGroups(["#ops"], [])).toEqual([{ label: "Other channels", channels: ["#ops"] }]);
  globalThis.fetch = (async () => Response.json({ webhooks: [], channels: ["#alerts", "#zoo"], joined: ["#zoo"] })) as unknown as typeof fetch;
  const { admin } = page();
  await admin.loadHooks();
  expect(admin.hookChannel).toBe("#zoo");
});

test("Open on a webhook joins when needed, reconnects, then opens the room", async () => {
  const calls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    calls.push(`${init.method || "GET"} ${String(input)} ${init.body || ""}`);
    return Response.json({ channel: "#alerts", joined: true });
  }) as unknown as typeof fetch;
  const core = { authenticated: true, account: "ada" };
  const session = { scope: () => ({ account: "ada" }), key: () => "ada", stopped: () => false, signingOut: () => false } as any;
  const admin = createAdminPage((value) => value, { core, session, connect: async () => { calls.push("connect"); }, openRoom: (room) => { calls.push(`open ${room}`); } });
  await admin.openHookChannel("#alerts");
  expect(calls).toEqual(['POST /api/webhooks/open {"channel":"#alerts"}', "connect", "open #alerts"]);
  expect(admin.hookBusy).toBe("");
});

test("webhook rows and the URL reveal offer Open, and the picker has groups", async () => {
  const html = await Bun.file(new URL("../partials/admin-page.html", import.meta.url)).text();
  expect(html).toContain("adminStatus.openHookChannel(hook.channel)");
  expect(html).toContain("adminStatus.openHookChannel(adminStatus.hookUrl?.channel || '')");
  expect(html).toContain('<optgroup :label="group.label">');
});
