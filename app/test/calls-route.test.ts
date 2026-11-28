// PUT /api/admin/calls: verified admins only, same-origin JSON only, validated, stored, and shown
// to everyone through /auth/me.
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

const hash = (token: string) => createHash("sha256").update(token).digest("hex");
const headers = (token: string | null, extra: Record<string, string> = {}) => ({
  ...(token ? { Cookie: `slirc_session=${token}` } : {}),
  Origin: ORIGIN, "Content-Type": "application/json", "X-Slirc-Admin": "1", ...extra,
});
const put = (token: string | null, body: unknown, extra: Record<string, string> = {}) =>
  app.request("/api/admin/calls", { method: "PUT", headers: headers(token, extra), body: JSON.stringify(body) });
const me = async (token: string) => (await (await app.request("/auth/me", { headers: { Cookie: `slirc_session=${token}` } })).json()) as any;

beforeEach(() => {
  db.query("DELETE FROM meta WHERE key = 'calls'").run();
  db.query("DELETE FROM sessions").run();
  db.query("DELETE FROM accounts WHERE nick IN ('member', 'unverified')").run();
  db.query("INSERT INTO accounts (nick, email, role, kind, verified_at, created_at) VALUES ('member', 'm@example.com', 'member', 'human', ?, ?), ('unverified', 'u@example.com', 'admin', 'human', NULL, ?)")
    .run(Date.now(), Date.now(), Date.now());
  for (const [token, nick] of [["admin", "bitbonsai"], ["member", "member"], ["unverified", "unverified"]]) {
    db.query("INSERT INTO sessions (token_hash, nick, created_at) VALUES (?, ?, ?)").run(hash(token), nick, Date.now());
  }
});

describe("PUT /api/admin/calls", () => {
  test("/auth/me defaults to MiroTalk P2P", async () => {
    expect((await me("member")).calls).toEqual({ enabled: true, provider: "mirotalk", label: "MiroTalk P2P", template: "https://p2p.mirotalk.com/join/{room}" });
  });

  test("an admin switches provider and everyone sees it", async () => {
    const response = await put("admin", { provider: "jitsi-ffmuc" });
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect((await response.json() as any).calls.template).toBe("https://meet.ffmuc.net/{room}");
    expect((await me("member")).calls).toMatchObject({ enabled: true, provider: "jitsi-ffmuc" });
  });

  test("off and custom are stored", async () => {
    expect((await put("admin", { provider: "off" })).status).toBe(200);
    expect((await me("member")).calls.enabled).toBe(false);
    expect((await put("admin", { provider: "custom", customUrl: "https://meet.example.com/{room}" })).status).toBe(200);
    expect((await me("member")).calls).toMatchObject({ enabled: true, provider: "custom", template: "https://meet.example.com/{room}" });
  });

  test("bad input is refused and nothing changes", async () => {
    for (const body of [{ provider: "zoom" }, {}, { provider: "custom", customUrl: "http://meet.example.com" }, { provider: "custom", customUrl: "https://a:b@meet.example.com" }, { provider: "custom", customUrl: "javascript:alert(1)" }]) {
      expect((await put("admin", body)).status).toBe(400);
    }
    expect((await me("member")).calls.provider).toBe("mirotalk");
  });

  test("members, unverified admins and signed-out callers are refused", async () => {
    expect((await put("member", { provider: "off" })).status).toBe(403);
    expect((await put("unverified", { provider: "off" })).status).toBe(403);
    expect((await put(null, { provider: "off" })).status).toBe(401);
    expect((await me("member")).calls.enabled).toBe(true);
  });

  test("cross-site requests are refused", async () => {
    expect((await put("admin", { provider: "off" }, { Origin: "https://evil.test" })).status).toBe(403);
    expect((await put("admin", { provider: "off" }, { "X-Slirc-Admin": "" })).status).toBe(403);
    expect((await app.request("/api/admin/calls", { method: "PUT", headers: { ...headers("admin"), "Content-Type": "text/plain" }, body: JSON.stringify({ provider: "off" }) })).status).toBe(403);
    expect((await me("member")).calls.enabled).toBe(true);
  });
});
