// Admin page Refresh: it always reloads or says why it can't, and never stays on "Refreshing…".
import { afterEach, expect, test } from "bun:test";
import { createAdminPage } from "@client/admin-page.ts";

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
