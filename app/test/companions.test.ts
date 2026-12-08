// Companion apps: the admin's list, its URL rules, the admin and CSRF gates, the signed handoff
// token, and the forwarded-command route.
import "./fixture.ts";

import { createHash } from "node:crypto";
import { beforeEach, describe, expect, test } from "bun:test";

process.chdir(new URL("..", import.meta.url).pathname);
const ORIGIN = "https://slirc.test";
process.env.APP_ORIGIN = ORIGIN;
process.env.SLIRC_MODE = "private_workspace";
process.env.OPEN_CHANNELS = "";

const { db } = await import("../src/db.ts");
await import("../src/accounts.ts");
const { app } = await import("../src/server.ts");
const { companionCommands, slashSuggestions } = await import("@client/commands.ts");
const { HANDOFF_TTL_MS, cleanCompanions, companionReplyText, companionUrlError, instanceCompanions, mintHandoffToken, verifyHandoffToken } = await import("../src/companions.ts");
const { companionUrl } = await import("../shared/companions.ts");

const hash = (token: string) => createHash("sha256").update(token).digest("hex");
const ROADMAP = { slug: "roadmap", label: "Roadmap", url: "https://roadmap.example.com/{room}?q={args}", slashCommand: "roadmap", icon: "map" };

const json = (token: string | null, extra: Record<string, string> = {}) => ({
  ...(token ? { Cookie: `slirc_session=${token}` } : {}),
  Origin: ORIGIN, "Content-Type": "application/json", ...extra,
});
const put = (token: string | null, body: unknown, extra: Record<string, string> = {}) =>
  app.request("/api/admin/companions", { method: "PUT", headers: json(token, { "X-Slirc-Admin": "1", ...extra }), body: JSON.stringify(body) });
const list = (token?: string) => app.request("/api/companions", { headers: token ? { Cookie: `slirc_session=${token}` } : {} });
const post = (path: string, token: string | null, body: unknown = {}, extra: Record<string, string> = {}) =>
  app.request(path, { method: "POST", headers: json(token, { "X-Slirc-Companion": "1", ...extra }), body: JSON.stringify(body) });

beforeEach(() => {
  db.query("DELETE FROM meta WHERE key = 'companions_config'").run();
  db.query("DELETE FROM sessions").run();
  db.query("DELETE FROM accounts WHERE nick IN ('member', 'unverified')").run();
  const now = Date.now();
  db.query("INSERT INTO accounts (nick, email, role, kind, verified_at, created_at) VALUES ('member', 'm@example.com', 'member', 'human', ?, ?), ('unverified', 'u@example.com', 'admin', 'human', NULL, ?)")
    .run(now, now, now);
  for (const [token, nick] of [["admin", "bitbonsai"], ["member", "member"], ["unverified", "unverified"]]) {
    db.query("INSERT INTO sessions (token_hash, nick, created_at) VALUES (?, ?, ?)").run(hash(token), nick, now);
  }
});

describe("companion URL rules", () => {
  test("https and this instance's /apps pages only", () => {
    expect(companionUrlError("https://roadmap.example.com/x?y=1")).toBeNull();
    expect(companionUrlError("/apps/notes")).toBeNull();
    for (const bad of ["http://example.com", "javascript:alert(1)", "data:text/html,hi", "https://a:b@example.com", "//evil.example.com", "/not-an-app", "https://example.com/\u0000", "https://example.com\\@evil.example.com", "", "https://example.com/" + "a".repeat(400)]) {
      expect(companionUrlError(bad), bad).not.toBeNull();
    }
  });

  test("the list refuses duplicates and unfilled entries", () => {
    expect(cleanCompanions([ROADMAP])).toEqual([ROADMAP]);
    expect(typeof cleanCompanions([ROADMAP, ROADMAP])).toBe("string");
    expect(typeof cleanCompanions([ROADMAP, { ...ROADMAP, slug: "other" }])).toBe("string");
    expect(typeof cleanCompanions([{ ...ROADMAP, label: "" }])).toBe("string");
    expect(typeof cleanCompanions([{ ...ROADMAP, slashCommand: "two words" }])).toBe("string");
    expect(typeof cleanCompanions([{ ...ROADMAP, icon: "<svg>" }])).toBe("string");
    expect(typeof cleanCompanions("nope")).toBe("string");
  });

  test("templates are filled in and encoded", () => {
    expect(companionUrl({ ...ROADMAP, url: "https://x.example.com/{slug}/{room}?q={args}" }, { room: "#dev test", args: "a&b" }))
      .toBe("https://x.example.com/roadmap/%23dev%20test?q=a%26b");
  });

  test("a reply is one plain line", () => {
    expect(companionReplyText("ready\n\nfor \u0007you\t")).toBe("ready for you");
    expect(companionReplyText("x".repeat(900)).length).toBe(400);
  });
});

test("a companion's command is suggested; one without a command is not", () => {
  expect(slashSuggestions("/road", [], companionCommands([ROADMAP])).map((command) => command.name)).toEqual(["roadmap"]);
  expect(slashSuggestions("/road", [], companionCommands([{ ...ROADMAP, slashCommand: null }]))).toEqual([]);
  // /call is a built-in that a companion may take over; it stays one suggestion.
  expect(slashSuggestions("/cal", [], companionCommands([{ ...ROADMAP, slashCommand: "call" }])).map((command) => command.name)).toEqual(["call"]);
});

describe("PUT /api/admin/companions", () => {
  test("signed out, members and unverified admins cannot write", async () => {
    expect((await put(null, { companions: [ROADMAP] })).status).toBe(401);
    expect((await put("member", { companions: [ROADMAP] })).status).toBe(403);
    expect((await put("unverified", { companions: [ROADMAP] })).status).toBe(403);
    expect(instanceCompanions()).toEqual([]);
  });

  test("an admin write needs the same-origin header", async () => {
    expect((await put("admin", { companions: [ROADMAP] }, { "X-Slirc-Admin": "0" })).status).toBe(403);
    expect((await put("admin", { companions: [ROADMAP] }, { Origin: "https://evil.test" })).status).toBe(403);
    expect(instanceCompanions()).toEqual([]);
  });

  test("an admin saves a validated list and everyone sees it", async () => {
    const response = await put("admin", { companions: [ROADMAP] });
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect((await response.json() as any).companions).toEqual([ROADMAP]);
    expect((await list("member")).status).toBe(200);
    expect(((await (await list("member")).json()) as any).companions).toEqual([ROADMAP]);
    const me = await (await app.request("/auth/me", { headers: { Cookie: "slirc_session=member" } })).json() as any;
    expect(me.companions).toEqual([ROADMAP]);
  });

  test("bad entries are refused and nothing changes", async () => {
    expect((await put("admin", { companions: [{ ...ROADMAP, url: "javascript:alert(1)" }] })).status).toBe(400);
    expect((await put("admin", {})).status).toBe(400);
    expect(instanceCompanions()).toEqual([]);
  });

  test("an empty list removes the row", async () => {
    expect((await put("admin", { companions: [ROADMAP] })).status).toBe(200);
    expect((await put("admin", { companions: [] })).status).toBe(200);
    expect(db.query("SELECT 1 FROM meta WHERE key = 'companions_config'").get()).toBeNull();
  });
});

describe("companion list reads", () => {
  test("signed out is 401 and never cached", async () => {
    const response = await list();
    expect(response.status).toBe(401);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(await response.text()).not.toContain("roadmap");
  });

  test("an agent is refused, a verified member is not", async () => {
    await put("admin", { companions: [ROADMAP] });
    expect((await list("unverified")).status).toBe(403);
    expect((await list("member")).status).toBe(200);
  });
});

describe("POST /api/companions/:slug/handoff", () => {
  test("mints a token the companion can verify, scoped to it and short-lived", async () => {
    await put("admin", { companions: [ROADMAP] });
    const response = await post("/api/companions/roadmap/handoff", "member");
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    const body = await response.json() as any;
    expect(body.url).toContain("slirc_handoff=");
    const claims = verifyHandoffToken(body.token, { aud: "roadmap" });
    expect(claims).toMatchObject({ nick: "member", aud: "roadmap", role: "member" });
    expect(typeof claims!.sub).toBe("string");
    expect(Array.isArray(claims!.channels)).toBe(true);
    expect(body.exp - Date.now()).toBeLessThanOrEqual(HANDOFF_TTL_MS);
  });

  test("another audience, a tampered token and an expired one are all refused", async () => {
    const { token } = mintHandoffToken({ sub: "a1", nick: "member", role: "member", channels: ["#dev"], aud: "roadmap" });
    expect(verifyHandoffToken(token, { aud: "links" })).toBeNull();
    const [body, signature] = token.split(".");
    const forged = `${Buffer.from(JSON.stringify({ sub: "a1", nick: "admin", role: "admin", channels: [], aud: "roadmap", exp: Date.now() + 60_000 })).toString("base64url")}.${signature}`;
    expect(verifyHandoffToken(forged)).toBeNull();
    expect(verifyHandoffToken(`${body}.${signature}x`)).toBeNull();
    expect(verifyHandoffToken("garbage")).toBeNull();
    const stale = mintHandoffToken({ sub: "a1", nick: "member", role: "member", channels: [], aud: "roadmap" }, Date.now() - HANDOFF_TTL_MS - 1);
    expect(verifyHandoffToken(stale.token)).toBeNull();
  });

  test("no cross-site minting, no unverified members, no unknown companion", async () => {
    await put("admin", { companions: [ROADMAP] });
    expect((await post("/api/companions/roadmap/handoff", "member", {}, { "X-Slirc-Companion": "0" })).status).toBe(403);
    expect((await post("/api/companions/roadmap/handoff", "unverified")).status).toBe(403);
    expect((await post("/api/companions/roadmap/handoff", null)).status).toBe(401);
    expect((await post("/api/companions/links/handoff", "member")).status).toBe(404);
  });
});

describe("GET /companions/:slug/handoff", () => {
  // One click in the sidebar, no script: the redirect itself carries the token.
  test("a member's click is redirected to the companion with a token it can verify", async () => {
    await put("admin", { companions: [{ slug: "links", label: "Links", url: "/apps/links", slashCommand: null, icon: "link" }] });
    const response = await app.request("/companions/links/handoff", { headers: { Cookie: "slirc_session=member" }, redirect: "manual" });
    expect(response.status).toBe(302);
    const location = new URL(response.headers.get("Location")!);
    expect(location.pathname).toBe("/apps/links");
    const token = location.searchParams.get("slirc_handoff")!;
    expect(verifyHandoffToken(token, { aud: "links" })).toMatchObject({ nick: "member", aud: "links" });
  });

  test("no session, no unverified member, no unknown companion", async () => {
    await put("admin", { companions: [{ slug: "links", label: "Links", url: "/apps/links", slashCommand: null, icon: "link" }] });
    const get = (path: string, token: string | null) => app.request(path, { headers: token ? { Cookie: `slirc_session=${token}` } : {}, redirect: "manual" });
    expect((await get("/companions/links/handoff", null)).status).toBe(401);
    expect((await get("/companions/links/handoff", "unverified")).status).toBe(403);
    expect((await get("/companions/roadmap/handoff", "member")).status).toBe(404);
  });
});

describe("POST /api/companions/:slug/command", () => {
  test("a forwarded command needs a signed-in verified member and this origin", async () => {
    await put("admin", { companions: [ROADMAP] });
    expect((await post("/api/companions/roadmap/command", null, { args: "hi" })).status).toBe(401);
    expect((await post("/api/companions/roadmap/command", "unverified", { args: "hi" })).status).toBe(403);
    expect((await post("/api/companions/roadmap/command", "member", { args: "hi" }, { "X-Slirc-Companion": "0" })).status).toBe(403);
    expect((await post("/api/companions/links/command", "member", { args: "hi" })).status).toBe(404);
  });

  test("a relative page on this instance has no forwardable address", async () => {
    await put("admin", { companions: [{ ...ROADMAP, slug: "notes", url: "/apps/notes", slashCommand: "notes", icon: null }] });
    const response = await post("/api/companions/notes/command", "member", { args: "hi", room: "#dev" });
    expect(response.status).toBe(400);
  });

  test("an unreachable companion fails closed", async () => {
    await put("admin", { companions: [{ ...ROADMAP, slug: "nowhere", url: "https://nowhere.invalid/hook?q={args}", slashCommand: "nowhere", icon: null }] });
    const response = await post("/api/companions/nowhere/command", "member", { args: "hi", room: "#dev" });
    expect(response.status).toBe(502);
  });
});
