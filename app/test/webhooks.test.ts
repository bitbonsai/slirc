import "./fixture.ts";

import { createHash } from "node:crypto";
import { beforeEach, describe, expect, mock, test } from "bun:test";

// Incoming webhooks: Ergo is stubbed. Posting and the +I grant are recorded, so this proves the
// gates, the secret check, the payload text and the cleanup, not delivery through Ergo.
const posted: { channel: string; text: string; nick: string }[] = [];
const allowed: string[] = [];
const grants = await import("../src/grants.ts");
mock.module("../src/grants.ts", () => ({
  ...grants,
  allowChannelAccess: async (channel: string, nick: string) => { allowed.push(`${channel} ${nick}`); },
  grantChannelAccess: async (channel: string, nick: string) => { allowed.push(`grant ${channel} ${nick}`); },
}));
const notes = await import("../src/update-notes.ts");
mock.module("../src/update-notes.ts", () => ({
  ...notes,
  postNote: async (channel: string, text: string, _timeout?: number, nick = "updates") => { posted.push({ channel, text, nick }); },
}));

process.env.IRC_CHANNEL = "#lobby";
const { db } = await import("../src/db.ts");
const { app } = await import("../src/server.ts");
const { resetRateLimits } = await import("../src/request-security.ts");
const { deleteChannelTree } = await import("../src/rooms.ts");
const hooks = await import("../src/webhooks.ts");

const ORIGIN = "https://app.example.test";
const sha = (value: string) => createHash("sha256").update(value).digest("hex");
db.query("INSERT OR IGNORE INTO accounts (nick, email, role, kind, verified_at, created_at) VALUES ('ada', 'ada@example.com', 'member', 'human', 1, 1)").run();
db.query("INSERT OR IGNORE INTO sessions (token_hash, nick, created_at) VALUES (?, 'bitbonsai', ?)").run(sha("admin-session"), Date.now());
db.query("INSERT OR IGNORE INTO sessions (token_hash, nick, created_at) VALUES (?, 'ada', ?)").run(sha("member-session"), Date.now());

const write = (token = "admin-session") => ({ Cookie: `slirc_session=${token}`, Origin: ORIGIN, "Content-Type": "application/json", "X-Slirc-Webhooks": "1" });
const create = (body: unknown, headers: Record<string, string> = write()) => app.request("/api/webhooks", { method: "POST", headers, body: JSON.stringify(body) });
const ingest = (path: string, body: string, type = "application/json") => app.request(path, { method: "POST", headers: { "Content-Type": type }, body });
const pathOf = (url: string) => new URL(url).pathname;

function seed(channel: string, visibility: "workspace" | "secret" | "direct" = "workspace", extra = "") {
  db.query(`INSERT INTO channels (channel, owner, visibility, created_at${extra ? ", " + extra : ""}) VALUES (?, 'ada', ?, 1${extra ? ", 1" : ""})`).run(channel, visibility);
}

async function hook(channel = "#ops", label = "Sentry") {
  const response = await create({ channel, label });
  expect(response.status).toBe(201);
  return await response.json() as { id: string; channel: string; label: string; url: string };
}

beforeEach(() => {
  posted.length = 0; allowed.length = 0;
  resetRateLimits();
  db.exec("DELETE FROM webhooks; DELETE FROM channels; DELETE FROM channel_members; DELETE FROM threads");
  seed("#ops");
});

describe("payload text", () => {
  test("plain text and {text}", () => {
    expect(hooks.payloadText("Backup done", "text/plain; charset=utf-8")).toBe("Backup done");
    expect(hooks.payloadText(JSON.stringify({ text: "Deploy finished" }), "application/json")).toBe("Deploy finished");
    expect(hooks.payloadText("not json", "application/json")).toBeNull();
  });

  test("Slack text, attachments and blocks", () => {
    expect(hooks.payloadText(JSON.stringify({ text: "Build failed", attachments: [{ title: "main #812", text: "3 tests failed" }, { fallback: "only fallback" }] })))
      .toBe("Build failed\n**main #812**\n3 tests failed\nonly fallback");
    expect(hooks.payloadText(JSON.stringify({ blocks: [
      { type: "header", text: { type: "plain_text", text: "Alert" } },
      { type: "section", text: { type: "mrkdwn", text: "CPU high" }, fields: [{ type: "mrkdwn", text: "host: web-1" }] },
      { type: "context", elements: [{ type: "mrkdwn", text: "grafana" }] },
      { type: "divider" },
    ] }))).toBe("Alert\nCPU high\nhost: web-1\ngrafana");
  });

  test("Discord content and embeds", () => {
    expect(hooks.payloadText(JSON.stringify({ content: "New release", embeds: [{ title: "v2.4.0", description: "Faster search", url: "https://example.com/v" }] })))
      .toBe("New release\n**v2.4.0** — Faster search — https://example.com/v");
  });

  test("control characters are stripped, blank runs collapse, empty is empty", () => {
    expect(hooks.payloadText("a\r\nQUIT :x\u{7}\n\n\n\nb", "text/plain")).toBe("a\nQUIT :x\n\nb");
    expect(hooks.payloadText(JSON.stringify({ text: " \u{1b}\n " }))).toBe("");
    expect(hooks.payloadText(JSON.stringify({ unrelated: 1 }))).toBe("");
  });

  test("long messages are cut on a character with an ellipsis", () => {
    const long = hooks.webhookMessage("Sentry", "é".repeat(5_000));
    expect(new TextEncoder().encode(long).length).toBeLessThanOrEqual(hooks.MAX_MESSAGE_BYTES);
    expect(long.startsWith("**Sentry:** é")).toBe(true);
    expect(long.endsWith("…")).toBe(true);
    const many = hooks.truncateMessage(Array.from({ length: 200 }, (_, i) => `line ${i}`).join("\n"));
    expect(many.split("\n")).toHaveLength(hooks.MAX_MESSAGE_LINES);
    expect(hooks.truncateMessage("short")).toBe("short");
  });
});

describe("management routes", () => {
  test("create returns the URL once; the list never has the secret", async () => {
    const created = await hook();
    expect(created.id).toMatch(/^wh_[0-9a-f]{12}$/);
    expect(created.url).toMatch(new RegExp(`^${ORIGIN}/api/hooks/${created.id}/[0-9a-f]{64}$`));
    const secret = created.url.split("/").at(-1)!;
    const row = db.query("SELECT secret_hash, created_by FROM webhooks WHERE id = ?").get(created.id) as { secret_hash: string; created_by: string };
    expect(row.secret_hash).toBe(sha(secret));
    const list = await app.request("/api/webhooks", { headers: { Cookie: "slirc_session=admin-session" } });
    expect(list.headers.get("Cache-Control")).toBe("no-store");
    const body = await list.json() as { webhooks: { id: string; channel: string; label: string }[]; channels: string[] };
    expect(body.webhooks).toEqual([{ id: created.id, channel: "#ops", label: "Sentry", createdAt: expect.any(Number), lastUsedAt: null }]);
    expect(body.channels).toContain("#ops");
    expect(JSON.stringify(body)).not.toContain(secret);
  });

  test("DMs, groups, threads, archived and unknown channels are refused", async () => {
    seed("#dm-ada-bitbonsai", "direct");
    seed("#crew", "secret", "is_group");
    seed("#old", "workspace", "archived_at");
    seed("#t-abc123");
    db.query("INSERT INTO threads (channel, parent, root, title, url, root_nick, root_text, root_time, last_activity, created_by, created_at) VALUES ('#t-abc123', '#ops', 'm1', 'x', '', 'ada', 'hi', 1, 1, 'ada', 1)").run();
    for (const channel of ["#dm-ada-bitbonsai", "#crew", "#old", "#t-abc123", "#nowhere", ""]) expect((await create({ channel, label: "x" })).status).toBe(400);
    expect((await create({ channel: "#ops", label: "  " })).status).toBe(400);
    expect((db.query("SELECT COUNT(*) AS n FROM webhooks").get() as { n: number }).n).toBe(0);
  });

  test("members, signed-out callers and missing CSRF are refused", async () => {
    expect((await create({ channel: "#ops", label: "x" }, write("member-session"))).status).toBe(403);
    expect((await app.request("/api/webhooks", { headers: { Cookie: "slirc_session=member-session" } })).status).toBe(403);
    expect((await app.request("/api/webhooks")).status).toBe(401);
    const { "X-Slirc-Webhooks": _, ...noHeader } = write();
    expect((await create({ channel: "#ops", label: "x" }, noHeader)).status).toBe(403);
    expect((await create({ channel: "#ops", label: "x" }, { ...write(), Origin: "https://evil.example" })).status).toBe(403);
    const created = await hook();
    expect((await app.request(`/api/webhooks/${created.id}`, { method: "DELETE", headers: noHeader })).status).toBe(403);
    expect((await app.request(`/api/webhooks/${created.id}/rotate`, { method: "POST", headers: write("member-session") })).status).toBe(403);
  });

  test("rotate kills the old URL; delete removes the row", async () => {
    const created = await hook();
    const rotated = await app.request(`/api/webhooks/${created.id}/rotate`, { method: "POST", headers: write() });
    expect(rotated.status).toBe(200);
    const { url } = await rotated.json() as { url: string };
    expect(url).not.toBe(created.url);
    expect((await ingest(pathOf(created.url), JSON.stringify({ text: "old" }))).status).toBe(404);
    expect((await ingest(pathOf(url), JSON.stringify({ text: "new" }))).status).toBe(200);
    expect((await app.request(`/api/webhooks/${created.id}`, { method: "DELETE", headers: write() })).status).toBe(204);
    expect((await ingest(pathOf(url), JSON.stringify({ text: "gone" }))).status).toBe(404);
    expect((await app.request(`/api/webhooks/${created.id}`, { method: "DELETE", headers: write() })).status).toBe(404);
  });
});

describe("opening a webhook's channel", () => {
  const open = (channel: string, headers: Record<string, string> = write()) => app.request("/api/webhooks/open", { method: "POST", headers, body: JSON.stringify({ channel }) });
  const member = (channel: string) => !!db.query("SELECT 1 FROM channel_members WHERE channel = ? AND nick = 'bitbonsai'").get(channel);

  test("the list says which channels the admin is in", async () => {
    seed("#mine");
    db.query("INSERT INTO channel_members (channel, nick) VALUES ('#mine', 'bitbonsai')").run();
    const body = await (await app.request("/api/webhooks", { headers: { Cookie: "slirc_session=admin-session" } })).json() as { channels: string[]; joined: string[] };
    expect(body.channels).toEqual(expect.arrayContaining(["#mine", "#ops"]));
    expect(body.joined).toContain("#mine");
    expect(body.joined).not.toContain("#ops");
  });

  test("an admin not in the channel joins it; a secret one gets the grant first", async () => {
    const workspace = await open("#ops");
    expect(workspace.status).toBe(200);
    expect(await workspace.json()).toEqual({ channel: "#ops", joined: true });
    expect(member("#ops")).toBe(true);
    expect(await (await open("#ops")).json()).toEqual({ channel: "#ops", joined: false });
    seed("#hidden", "secret");
    expect(await (await open("#hidden")).json()).toEqual({ channel: "#hidden", joined: true });
    expect(allowed).toEqual(["grant #hidden bitbonsai"]);
    expect(member("#hidden")).toBe(true);
  });

  test("members, missing CSRF, DMs and unknown channels are refused", async () => {
    seed("#dm-ada-bitbonsai", "direct");
    expect((await open("#ops", write("member-session"))).status).toBe(403);
    const { "X-Slirc-Webhooks": _, ...noHeader } = write();
    expect((await open("#ops", noHeader)).status).toBe(403);
    expect((await open("#dm-ada-bitbonsai")).status).toBe(404);
    expect((await open("#nowhere")).status).toBe(404);
    expect(member("#ops")).toBe(false);
  });
});

describe("POST /api/hooks/:id/:secret", () => {
  test("posts as the hook bot with the label and records last use", async () => {
    const created = await hook();
    const response = await ingest(pathOf(created.url), JSON.stringify({ text: "500 spike on /api/auth" }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    expect(posted).toEqual([{ channel: "#ops", text: "**Sentry:** 500 spike on /api/auth", nick: "hook" }]);
    expect(allowed).toEqual([]);
    expect((db.query("SELECT last_used_at FROM webhooks WHERE id = ?").get(created.id) as { last_used_at: number | null }).last_used_at).toBeGreaterThan(0);
  });

  test("a secret channel lets the hook bot in first", async () => {
    seed("#private", "secret");
    const created = await hook("#private", "Deploy");
    expect((await ingest(pathOf(created.url), "done", "text/plain")).status).toBe(200);
    expect(allowed).toEqual(["#private hook"]);
    expect(posted[0]).toEqual({ channel: "#private", text: "**Deploy:** done", nick: "hook" });
  });

  test("a wrong secret, an unknown id and a disabled hook are the same 404", async () => {
    const created = await hook();
    const [, , , id, secret] = pathOf(created.url).split("/");
    expect((await ingest(`/api/hooks/${id}/${"0".repeat(64)}`, JSON.stringify({ text: "x" }))).status).toBe(404);
    expect((await ingest(`/api/hooks/wh_000000000000/${secret}`, JSON.stringify({ text: "x" }))).status).toBe(404);
    db.query("UPDATE webhooks SET disabled_at = 1 WHERE id = ?").run(id);
    expect((await ingest(pathOf(created.url), JSON.stringify({ text: "x" }))).status).toBe(404);
    expect(posted).toEqual([]);
  });

  test("an archived target channel is a 404", async () => {
    const created = await hook();
    db.query("UPDATE channels SET archived_at = 1 WHERE channel = '#ops'").run();
    expect((await ingest(pathOf(created.url), JSON.stringify({ text: "x" }))).status).toBe(404);
  });

  test("a body over 16 KB is a 413, an empty payload a 400", async () => {
    const created = await hook();
    expect((await ingest(pathOf(created.url), JSON.stringify({ text: "x".repeat(17_000) }))).status).toBe(413);
    expect((await ingest(pathOf(created.url), JSON.stringify({ text: "\u{0}\n" }))).status).toBe(400);
    expect((await ingest(pathOf(created.url), "{nope")).status).toBe(400);
    expect(posted).toEqual([]);
  });

  test("more than 10 posts a minute per hook is a 429 with Retry-After", async () => {
    const created = await hook();
    for (let i = 0; i < 10; i++) expect((await ingest(pathOf(created.url), "ping", "text/plain")).status).toBe(200);
    const limited = await ingest(pathOf(created.url), "ping", "text/plain");
    expect(limited.status).toBe(429);
    expect(limited.headers.get("Retry-After")).toBe("60");
  });

  test("more than 60 posts a minute per address is a 429, before the secret check", async () => {
    for (let i = 0; i < 60; i++) expect((await ingest(`/api/hooks/wh_000000000000/${i}`, "x", "text/plain")).status).toBe(404);
    expect((await ingest("/api/hooks/wh_000000000000/x", "x", "text/plain")).status).toBe(429);
  });
});

test("deleting a channel removes its webhooks", async () => {
  const created = await hook();
  seed("#other");
  const kept = await hook("#other", "Keep");
  await deleteChannelTree("#ops", async () => {}, async () => {});
  expect((db.query("SELECT id FROM webhooks").all() as { id: string }[]).map((row) => row.id)).toEqual([kept.id]);
  expect((await ingest(pathOf(created.url), JSON.stringify({ text: "x" }))).status).toBe(404);
});
