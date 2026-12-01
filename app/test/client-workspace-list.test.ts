// The browser's workspace list: carried between origins in the fragment, merged, and filtered.
import { expect, test } from "bun:test";
import { MAX_WORKSPACES, RAIL_EXPANDED_KEY, WORKSPACE_LIST_KEY, WORKSPACE_ORDER_KEY, decodeWorkspaceOrder, decodeWorkspaces, encodeWorkspaces, readWorkspaceOrder, writeWorkspaceOrder, mergeWorkspaces, readRailExpanded, readWorkspaceList, savedWorkspaces, takeCarriedWorkspaces, workspaceLink, writeRailExpanded } from "../client/workspace-list.ts";

const NOW = 1_763_900_000_000;
const memory = () => { const map = new Map<string, string>(); return { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => { map.set(k, v); }, map }; };
const page = (origin: string, hash = "", pathname = "/") => ({ origin, hash, pathname, search: "" });
const hist = () => { const urls: string[] = []; return { state: null, replaceState: (_d: unknown, _u: string, url?: string | URL | null) => { urls.push(String(url)); }, urls }; };

test("encode and decode round-trip, newest first", () => {
  const text = encodeWorkspaces({ "https://xmiro.slirc.app": NOW - 10, "https://calango.slirc.app": NOW - 5 });
  expect(text).toBe(`calango.slirc.app:${NOW - 5},xmiro.slirc.app:${NOW - 10}`);
  expect(decodeWorkspaces(text, NOW)).toEqual({ "https://calango.slirc.app": NOW - 5, "https://xmiro.slirc.app": NOW - 10 });
});

test("only addresses the dialog accepts get in", () => {
  const text = ["evil.example.com:1", "http://x.slirc.app:1", "a.slirc.app:8443:1", "user@x.slirc.app:1", "bare:1", "ok.slirc.app:abc", "ok.slirc.app:2", "-bad.slirc.app:1"].join(",");
  expect(decodeWorkspaces(text, NOW)).toEqual({ "https://evil.example.com": 1, "https://ok.slirc.app": 2 });
});

test("future times are clamped and the size is capped", () => {
  expect(decodeWorkspaces(`a.slirc.app:${NOW * 10}`, NOW)).toEqual({ "https://a.slirc.app": NOW });
  const many = Array.from({ length: 40 }, (_, i) => `w${i}.slirc.app:${i + 1}`).join(",");
  expect(Object.keys(decodeWorkspaces(many, NOW))).toHaveLength(MAX_WORKSPACES);
  expect(decodeWorkspaces("a.slirc.app:1,".repeat(300), NOW)).toEqual({});
});

test("merge is a union by origin that keeps the latest use, and removals here stay removed", () => {
  const list = { saved: { "https://a.slirc.app": 5, "https://b.slirc.app": 9 }, removed: { "https://c.slirc.app": 3 } };
  const merged = mergeWorkspaces(list, { "https://a.slirc.app": 7, "https://b.slirc.app": 1, "https://c.slirc.app": 8, "https://d.slirc.app": 2 });
  expect(merged.saved).toEqual({ "https://a.slirc.app": 7, "https://b.slirc.app": 9, "https://d.slirc.app": 2 });
  expect(merged.removed).toEqual({ "https://c.slirc.app": 3 });
});

test("a carried list can't plant a foreign host, but keeps one this browser already saved", () => {
  const list = { saved: { "https://chat.example.org": 4 }, removed: {} };
  const merged = mergeWorkspaces(list, { "https://slirc-login.example": 9, "https://chat.example.org": 6, "https://app.slirc.org": 5, "https://xmiro.slirc.app": 3, "https://slirc.app.evil.com": 2 });
  expect(merged.saved).toEqual({ "https://chat.example.org": 6, "https://app.slirc.org": 5, "https://xmiro.slirc.app": 3 });
  const store = memory();
  takeCarriedWorkspaces(page("https://calango.slirc.app", `#workspaces=slirc-login.example:${NOW - 1},a.slirc.app:${NOW - 2}`), hist(), store, NOW);
  expect(savedWorkspaces("https://calango.slirc.app", store, NOW)).toEqual(["https://a.slirc.app"]);
  // A self-hosted origin does not accept hosted origins carried in a fragment either.
  const selfHosted = memory();
  takeCarriedWorkspaces(page("https://chat.example.org", `#workspaces=a.slirc.app:${NOW - 1},app.slirc.org:${NOW - 2}`), hist(), selfHosted, NOW);
  expect(savedWorkspaces("https://chat.example.org", selfHosted, NOW)).toEqual([]);
});

test("switching carries the list to the other origin, which merges it and strips the fragment", () => {
  const calango = memory(), xmiro = memory();
  takeCarriedWorkspaces(page("https://calango.slirc.app"), hist(), calango, NOW - 1000);
  // ai-guild was saved on calango earlier.
  calango.setItem(WORKSPACE_LIST_KEY, JSON.stringify({ saved: { ...JSON.parse(calango.getItem(WORKSPACE_LIST_KEY)!).saved, "https://ai-guild.slirc.app": NOW - 5000 }, removed: {} }));
  const link = workspaceLink("https://xmiro.slirc.app", "https://calango.slirc.app", calango, NOW);
  expect(link).toBe(`https://xmiro.slirc.app/#workspaces=calango.slirc.app:${NOW},ai-guild.slirc.app:${NOW - 5000}`);
  expect(link).not.toContain("?");
  const h = hist();
  takeCarriedWorkspaces(page("https://xmiro.slirc.app", link.slice(link.indexOf("#"))), h, xmiro, NOW + 10);
  expect(h.urls).toEqual(["/"]);
  expect(savedWorkspaces("https://xmiro.slirc.app", xmiro, NOW + 10)).toEqual(["https://calango.slirc.app", "https://ai-guild.slirc.app"]);
  // And back: calango knows xmiro too.
  expect(savedWorkspaces("https://calango.slirc.app", calango, NOW + 20)).toEqual(["https://xmiro.slirc.app", "https://ai-guild.slirc.app"]);
});

test("a load without the fragment leaves the address alone", () => {
  const h = hist(), store = memory();
  takeCarriedWorkspaces(page("https://calango.slirc.app", "#/rooms"), h, store, NOW);
  expect(h.urls).toEqual([]);
  expect(readWorkspaceList(store, NOW).saved).toEqual({ "https://calango.slirc.app": NOW });
});

test("a page served from a port keeps ported origins in its list", () => {
  const g = globalThis as { location?: unknown };
  const before = g.location;
  g.location = { port: "8443" };
  try {
    const here = "https://dev.example.test:8443";
    const store = memory();
    takeCarriedWorkspaces(page(here), hist(), store, NOW);
    expect(readWorkspaceList(store, NOW).saved).toEqual({ [here]: NOW });
    expect(workspaceLink("https://xmiro.slirc.app", here, store, NOW + 1)).toBe(`https://xmiro.slirc.app/#workspaces=dev.example.test:8443:${NOW + 1}`);
    expect(decodeWorkspaces("dev.example.test:8443:1,a.slirc.app:443:2,a.slirc.app:0:3", NOW)).toEqual({ [here]: 1 });
    expect(savedWorkspaces("https://xmiro.slirc.app", store, NOW + 1)).toEqual([here]);
  } finally {
    g.location = before;
  }
});

test("without a port on the page, a ported origin never gets in", () => {
  expect(decodeWorkspaces("dev.example.test:8443:1", NOW)).toEqual({});
  const store = memory();
  store.setItem(WORKSPACE_LIST_KEY, JSON.stringify({ saved: { "https://dev.example.test:8443": 1, "https://ok.slirc.app": 2 } }));
  expect(readWorkspaceList(store, NOW).saved).toEqual({ "https://ok.slirc.app": 2 });
});

test("a dev origin on a port or http is never saved", () => {
  const store = memory();
  takeCarriedWorkspaces(page("http://localhost:8080"), hist(), store, NOW);
  expect(readWorkspaceList(store, NOW).saved).toEqual({});
  expect(workspaceLink("https://a.slirc.app", "http://localhost:8080", store, NOW)).toBe("https://a.slirc.app/");
});

test("a broken or tampered stored list is cleaned on read", () => {
  const store = memory();
  store.setItem(WORKSPACE_LIST_KEY, "{not json");
  expect(readWorkspaceList(store, NOW)).toEqual({ saved: {}, removed: {} });
  store.setItem(WORKSPACE_LIST_KEY, JSON.stringify({ saved: { "javascript:alert(1)": 1, "https://ok.slirc.app": 2, "https://x.slirc.app/path": 3 } }));
  expect(readWorkspaceList(store, NOW).saved).toEqual({ "https://ok.slirc.app": 2 });
});

test("the rail's expanded state is kept per device and starts folded", () => {
  const store = memory();
  expect(readRailExpanded(store)).toBe(false);
  writeRailExpanded(true, store);
  expect(store.map.get(RAIL_EXPANDED_KEY)).toBe("1");
  expect(readRailExpanded(store)).toBe(true);
  writeRailExpanded(false, store);
  expect(readRailExpanded(store)).toBe(false);
  expect(readRailExpanded(null)).toBe(false);
});

test("the rail's order rides at the end of the fragment, and older readers skip it", () => {
  const text = encodeWorkspaces({ "https://a.slirc.app": NOW - 1 }, ["https://b.slirc.app", "https://a.slirc.app"]);
  expect(text).toBe(`a.slirc.app:${NOW - 1},order=b.slirc.app|a.slirc.app`);
  expect(decodeWorkspaces(text, NOW)).toEqual({ "https://a.slirc.app": NOW - 1 });
  expect(decodeWorkspaceOrder(text)).toEqual(["https://b.slirc.app", "https://a.slirc.app"]);
  expect(decodeWorkspaceOrder("order=b.slirc.app|http://x|a b|b.slirc.app")).toEqual(["https://b.slirc.app"]);
  expect(decodeWorkspaceOrder(`a.slirc.app:${NOW}`)).toEqual([]);
});

test("switching carries the order, and the other origin keeps it instead of its own", () => {
  const here = memory();
  writeWorkspaceOrder(["https://b.slirc.app", "https://a.slirc.app"], here);
  const link = workspaceLink("https://b.slirc.app", "https://a.slirc.app", here, NOW);
  expect(link).toContain(",order=b.slirc.app|a.slirc.app");

  const there = memory();
  writeWorkspaceOrder(["https://a.slirc.app", "https://b.slirc.app"], there);
  const h = hist();
  takeCarriedWorkspaces(page("https://b.slirc.app", link.slice(link.indexOf("#"))), h, there, NOW);
  expect(readWorkspaceOrder(there)).toEqual(["https://b.slirc.app", "https://a.slirc.app"]);
  expect(h.urls).toEqual(["/"]);
});

test("a carried order names only workspaces this browser lists, and a stored one is cleaned", () => {
  const store = memory();
  takeCarriedWorkspaces(page("https://b.slirc.app", "#workspaces=order=evil.example.com|a.slirc.app|b.slirc.app"), hist(), store, NOW);
  expect(readWorkspaceOrder(store)).toEqual(["https://b.slirc.app"]);
  store.setItem(WORKSPACE_ORDER_KEY, JSON.stringify(["https://a.slirc.app", "nope", 4, "https://a.slirc.app", "http://b.slirc.app"]));
  expect(readWorkspaceOrder(store)).toEqual(["https://a.slirc.app"]);
  store.setItem(WORKSPACE_ORDER_KEY, "{broken");
  expect(readWorkspaceOrder(store)).toEqual([]);
});
