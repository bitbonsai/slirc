// Admin page Refresh: it always reloads or says why it can't, and never stays on "Refreshing…".
import { afterEach, expect, test } from "bun:test";
import { createAdminPage, webhookChannelGroups } from "@client/admin-page.ts";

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

test("the Agents section starts closed and offers Remove all beside the toggle", async () => {
  const html = await Bun.file(new URL("../partials/admin-page.html", import.meta.url)).text();
  expect(html).toContain('x-show="adminStatus.agentsLoaded && adminStatus.agentsOpen"');
  expect(html).toContain("adminStatus.askRemoveAllAgents($el)");
  expect(html).toContain(":aria-expanded=\"adminStatus.agentsOpen ? 'true' : 'false'\"");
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

// The right-hand section menu: one link per section, the section it is over marked current, and no
// observer left behind when the page goes away.
const sectionIds = ["admin-status", "admin-branding", "admin-calls", "admin-agents", "admin-bots", "admin-webhooks"];

function fakeDom() {
  const watched: string[] = [];
  const scrolled: { id: string; behavior: string }[] = [];
  const element = (id: string) => ({ id, scrollIntoView: (options: ScrollIntoViewOptions) => scrolled.push({ id, behavior: String(options.behavior) }) }) as any;
  const observers: { watched: string[]; disconnected: boolean; fire: (entries: any[]) => void }[] = [];
  (globalThis as any).document = { getElementById: (id: string) => element(id) };
  (globalThis as any).IntersectionObserver = class {
    record: { watched: string[]; disconnected: boolean; fire: (entries: any[]) => void };
    constructor(callback: (entries: any[]) => void) {
      this.record = { watched, disconnected: false, fire: callback };
      observers.push(this.record);
    }
    observe(target: { id: string }) { this.record.watched.push(target.id); }
    disconnect() { this.record.disconnected = true; }
  };
  return { observers, scrolled };
}

test("the section menu watches every section and marks the one on screen", () => {
  const { observers, scrolled } = fakeDom();
  try {
    answer({ status: null });
    const { admin } = page();
    admin.open();
    expect(observers.length).toBe(1);
    expect(observers[0]!.watched).toEqual(sectionIds);

    observers[0]!.fire([
      { isIntersecting: false, target: { id: "admin-status" }, boundingClientRect: { top: -400 } },
      { isIntersecting: true, target: { id: "admin-bots" }, boundingClientRect: { top: 120 } },
      { isIntersecting: true, target: { id: "admin-webhooks" }, boundingClientRect: { top: 600 } },
    ]);
    expect(admin.activeSection).toBe("admin-bots");

    admin.jump("admin-agents");
    expect(admin.activeSection).toBe("admin-agents");
    expect(scrolled.at(-1)?.id).toBe("admin-agents");

    // The smooth scroll a click starts passes other sections; the clicked one keeps the highlight.
    admin.jump("admin-webhooks");
    observers[0]!.fire([{ isIntersecting: true, target: { id: "admin-bots" }, boundingClientRect: { top: 120 } }]);
    expect(admin.activeSection).toBe("admin-webhooks");

    admin.destroy();
    expect(observers[0]!.disconnected).toBe(true);
    expect(admin.activeSection).toBe("admin-status");
  } finally {
    delete (globalThis as any).document;
    delete (globalThis as any).IntersectionObserver;
  }
});

test("the section menu is a link per section and follows the Branding rule", async () => {
  const html = await Bun.file(new URL("../partials/admin-page.html", import.meta.url)).text();
  for (const id of sectionIds) {
    expect(html).toContain(`href="#${id}"`);
    expect(html).toContain(`id="${id}"`);
  }
  expect(html).toContain('class="admin-toc"');
  expect(html).toContain('x-show="!workspace.logo" :class="{ active: activeSection === \'admin-branding\' }"');
  for (const label of ["Status", "Branding", "Calls", "Agents", "Bots", "Webhooks"]) expect(html).toContain(`>${label}</a>`);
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
