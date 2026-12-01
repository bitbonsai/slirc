// SQLite FTS5 global message search: indexing, edits, redacts, CHATHISTORY backfill parsing,
// safe MATCH escaping, filters, live membership/block/thread boundaries, and /api/search route.
import "./fixture.ts";

import { createHash } from "node:crypto";
import { beforeEach, expect, test } from "bun:test";

process.chdir(new URL("..", import.meta.url).pathname);
const { db } = await import("../src/db.ts");
const { app } = await import("../src/server.ts");
const {
  buildFtsMatch,
  deleteIndexedChannel,
  indexMessage,
  parseGlobalSearchQuery,
  removeIndexedMessage,
  renameIndexedChannel,
  searchIndexedMessages,
} = await import("../src/message-search.ts");
const { createDirectConversation } = await import("../src/rooms.ts");
const { setBlocked } = await import("../src/safety.ts");
const { indexHistoryItems } = await import("../src/slirc-bot.ts");
const { parseLine } = await import("../shared/irc.ts");

const sha = (value: string) => createHash("sha256").update(value).digest("hex");
const cookie = (token: string) => ({ Cookie: `slirc_session=${token}` });
const get = (path: string, token?: string) => app.request(path, { headers: token ? cookie(token) : {} });

function createAccount(nick: string, kind = "human", role = "member"): string {
  const id = `acct-${nick}`;
  db.query(`INSERT INTO accounts (account_id, nick, email, role, kind, owner, verified_at, created_at) VALUES (?, ?, ?, ?, ?, NULL, 1, 1)
            ON CONFLICT(nick) DO UPDATE SET role = excluded.role, kind = excluded.kind, verified_at = 1`).run(id, nick, `${nick}@example.test`, role, kind);
  db.query("INSERT INTO sessions (token_hash, nick, created_at) VALUES (?, ?, ?)").run(sha(`${nick}-token`), nick, Date.now());
  return (db.query("SELECT account_id FROM accounts WHERE nick = ?").get(nick) as { account_id: string }).account_id;
}

let adaId = "";
let benId = "";
let eveId = "";
let dmChannel = "";

beforeEach(() => {
  db.exec(`
    DELETE FROM messages_fts;
    DELETE FROM messages_index;
    DELETE FROM blocks;
    DELETE FROM sessions;
    DELETE FROM threads;
    DELETE FROM direct_conversations;
    DELETE FROM closed_direct_conversations;
    DELETE FROM channel_members;
    DELETE FROM channels;
    DELETE FROM meta WHERE key LIKE 'search:backfilled:%';
  `);
  db.exec("DELETE FROM accounts WHERE nick <> 'bitbonsai'");
  db.query("UPDATE accounts SET role = 'admin', verified_at = COALESCE(verified_at, 1), hide_greeting = 0 WHERE nick = 'bitbonsai'").run();
  adaId = createAccount("ada");
  benId = createAccount("ben");
  eveId = createAccount("eve");
  createAccount("robo", "agent");

  db.query("INSERT INTO channels (channel, owner, visibility, created_at) VALUES ('#general', 'ada', 'workspace', 1)").run();
  db.query("INSERT INTO channel_members (channel, nick) VALUES ('#general', 'ada'), ('#general', 'ben'), ('#general', 'eve')").run();

  db.query("INSERT INTO channels (channel, owner, visibility, created_at) VALUES ('#vault', 'ada', 'secret', 1)").run();
  db.query("INSERT INTO channel_members (channel, nick) VALUES ('#vault', 'ada')").run();

  dmChannel = createDirectConversation("ada", "ben", "ada", true).channel;
});

test("parseGlobalSearchQuery and buildFtsMatch extract filters and safely escape FTS5 operators", () => {
  expect(parseGlobalSearchQuery("in:#general from:@Ada deploy plan")).toEqual({
    inFilter: "#general",
    from: "ada",
    terms: ["deploy", "plan"],
  });
  expect(parseGlobalSearchQuery("in:@ben roadmap")).toEqual({
    inFilter: "@ben",
    from: null,
    terms: ["roadmap"],
  });
  // FTS5 syntax characters are stripped so user input never triggers syntax errors.
  expect(buildFtsMatch(['"foo"', "OR", "NEAR(a,b)", "café-2026"])).toBe('"foo"* AND "or"* AND "near"* AND "a"* AND "b"* AND "café"* AND "2026"*');
  expect(buildFtsMatch(["***", "()"])).toBe("");
});

test("FTS5 indexes messages, supports prefix & diacritic search, edits, redacts, and safe syntax", () => {
  const t0 = Date.UTC(2026, 10, 1, 10, 0, 0);
  expect(indexMessage({ msgid: "m1", channel: "#general", author: "ada", account: "ada", body: "Café deployment checklist", at: t0 })).toBe(true);
  // Duplicate msgid is ignored.
  expect(indexMessage({ msgid: "m1", channel: "#general", author: "ada", account: "ada", body: "duplicate", at: t0 + 1000 })).toBe(false);
  expect(indexMessage({ msgid: "m2", channel: "#general", author: "ben", account: "ben", body: "Shipped the search index", at: t0 + 2000, replyRoot: "m1" })).toBe(true);

  // Prefix + diacritic folding.
  const cafe = searchIndexedMessages("ada", { q: "cafe dep" });
  expect(cafe.total).toBe(1);
  expect(cafe.hits[0]!.id).toBe("m1");

  // Raw FTS5 operators never throw.
  expect(() => searchIndexedMessages("ada", { q: '") OR (foo* NOT bar' })).not.toThrow();

  // Edit replaces old msgid and keeps original timestamp.
  expect(indexMessage({ msgid: "m1-edit", channel: "#general", author: "ada", account: "ada", body: "Espresso deployment checklist", at: t0 + 9000, replaces: "m1" })).toBe(true);
  expect(searchIndexedMessages("ada", { q: "cafe" }).total).toBe(0);
  const edited = searchIndexedMessages("ada", { q: "espresso" });
  expect(edited.total).toBe(1);
  expect(edited.hits[0]!.id).toBe("m1-edit");
  expect(edited.hits[0]!.time).toBe(new Date(t0).toISOString());

  // Thread reply flag is preserved.
  const replyHit = searchIndexedMessages("ada", { q: "search" });
  expect(replyHit.hits[0]!.inThread).toBe(true);

  // REDACT removes message from index.
  expect(removeIndexedMessage("m2", "#general")).toBe(true);
  expect(searchIndexedMessages("ada", { q: "search" }).total).toBe(0);
});

test("visibility enforces secret channels, DMs, threads, blocks, and daily greetings", () => {
  const t0 = Date.UTC(2026, 10, 2, 10, 0, 0);
  indexMessage({ msgid: "pub1", channel: "#general", author: "ada", account: "ada", body: "needle in general", at: t0 });
  indexMessage({ msgid: "sec1", channel: "#vault", author: "ada", account: "ada", body: "needle in vault", at: t0 + 1000 });
  indexMessage({ msgid: "dm1", channel: dmChannel, author: "ben", account: "ben", body: "needle in dm", at: t0 + 2000 });

  // Thread under #vault: ben has child row but NOT parent membership, so ben must not see it.
  db.query("INSERT INTO channels (channel, owner, visibility, created_at) VALUES ('#t-vault-1', 'ada', 'secret', 1)").run();
  db.query("INSERT INTO threads (channel, parent, root, title, url, created_by, created_at, last_activity) VALUES ('#t-vault-1', '#vault', 'sec1', 'Vault thread', '', 'ada', 1, 1)").run();
  db.query("INSERT INTO channel_members (channel, nick) VALUES ('#t-vault-1', 'ada'), ('#t-vault-1', 'ben')").run();
  indexMessage({ msgid: "thr1", channel: "#t-vault-1", author: "ada", account: "ada", body: "needle in vault thread", at: t0 + 3000 });

  // Ada sees general, vault, vault thread, and DM with ben.
  const adaHits = searchIndexedMessages("ada", { q: "needle" });
  expect(adaHits.hits.map((h) => h.id)).toEqual(["thr1", "dm1", "sec1", "pub1"]);
  const dmHit = adaHits.hits.find((h) => h.id === "dm1")!;
  expect(dmHit.isDirect).toBe(true);
  expect(dmHit.directNick).toBe("ben");
  expect(dmHit.channelLabel).toBe("@ben");

  // Ben sees general and DM, never #vault or #t-vault-1.
  expect(searchIndexedMessages("ben", { q: "needle" }).hits.map((h) => h.id)).toEqual(["dm1", "pub1"]);
  // Eve sees only general.
  expect(searchIndexedMessages("eve", { q: "needle" }).hits.map((h) => h.id)).toEqual(["pub1"]);
  // Explicitly asking for in:#vault as eve returns nothing.
  expect(searchIndexedMessages("eve", { q: "in:#vault needle" }).total).toBe(0);

  // Removing ada from #vault hides its hits immediately on next query.
  db.query("DELETE FROM channel_members WHERE channel = '#vault' AND nick = 'ada'").run();
  expect(searchIndexedMessages("ada", { q: "needle" }).hits.map((h) => h.id)).toEqual(["dm1", "pub1"]);

  // Blocking ben hides ben's messages and the DM with ben for ada.
  setBlocked(adaId, benId, true);
  expect(searchIndexedMessages("ada", { q: "needle" }).hits.map((h) => h.id)).toEqual(["pub1"]);
  expect(searchIndexedMessages("ada", { q: "in:@ben needle" }).total).toBe(0);

  // Daily greeting hidden when hide_greeting = 1.
  indexMessage({ msgid: "greet1", channel: "#general", author: "welcome", account: "welcome", body: "[Giphy: needle gday] https://media.giphy.com/x.gif", at: t0 + 4000 });
  expect(searchIndexedMessages("eve", { q: "needle" }).hits.some((h) => h.id === "greet1")).toBe(true);
  db.query("UPDATE accounts SET hide_greeting = 1 WHERE account_id = ?").run(eveId);
  expect(searchIndexedMessages("eve", { q: "needle" }).hits.some((h) => h.id === "greet1")).toBe(false);
});

test("filters (in:, from:, kind) and channel rename/delete work", () => {
  const t0 = Date.UTC(2026, 10, 3, 10, 0, 0);
  indexMessage({ msgid: "img1", channel: "#general", author: "ada", account: "ada", body: "Screenshot /api/uploads/abc123", at: t0 });
  indexMessage({ msgid: "lnk1", channel: "#general", author: "ben", account: "ben", body: "Docs at https://slirc.org/docs", at: t0 + 1000 });
  indexMessage({ msgid: "dm2", channel: dmChannel, author: "ben", account: "ben", body: "Private note", at: t0 + 2000 });

  expect(searchIndexedMessages("ada", { q: "in:@ben" }).hits.map((h) => h.id)).toEqual(["dm2"]);
  expect(searchIndexedMessages("ada", { q: "from:@ben in:#general" }).hits.map((h) => h.id)).toEqual(["lnk1"]);
  expect(searchIndexedMessages("ada", { kind: "images" }).hits.map((h) => h.id)).toEqual(["img1"]);
  expect(searchIndexedMessages("ada", { kind: "links" }).hits.map((h) => h.id)).toEqual(["lnk1"]);

  renameIndexedChannel("#general", "#lobby");
  db.query("UPDATE channel_members SET channel = '#lobby' WHERE channel = '#general'").run();
  expect(searchIndexedMessages("ada", { q: "in:#lobby docs" }).hits.map((h) => h.id)).toEqual(["lnk1"]);
  expect(searchIndexedMessages("ada", { q: "in:#general docs" }).total).toBe(0);

  deleteIndexedChannel("#lobby");
  expect(searchIndexedMessages("ada", { q: "docs" }).total).toBe(0);
});

test("indexHistoryItems indexes single and multiline CHATHISTORY items", () => {
  const items = [
    parseLine("@msgid=h1;time=2026-11-01T10:00:00.000Z;account=ada :ada!u@h PRIVMSG #general :First line"),
    parseLine("@msgid=h2;time=2026-11-01T10:01:00.000Z;account=ben :ben!u@h BATCH +ml1 draft/multiline #general"),
    parseLine("@batch=ml1 :ben!u@h PRIVMSG #general :Part one"),
    parseLine("@batch=ml1;draft/multiline-concat :ben!u@h PRIVMSG #general : continued"),
    parseLine("@batch=ml1 :ben!u@h PRIVMSG #general :Second line"),
  ];
  expect(indexHistoryItems("#general", items)).toBe(2);
  // Idempotent on second run.
  expect(indexHistoryItems("#general", items)).toBe(0);

  const hit = searchIndexedMessages("ada", { q: "continued" });
  expect(hit.total).toBe(1);
  expect(hit.hits[0]!.id).toBe("h2");
  expect(hit.hits[0]!.text).toBe("Part one continued\nSecond line");
});

test("GET /api/search enforces auth, no-store, and viewer membership", async () => {
  indexMessage({ msgid: "r1", channel: "#general", author: "ada", account: "ada", body: "launch checklist", at: Date.UTC(2026, 10, 4, 12, 0, 0) });
  indexMessage({ msgid: "r2", channel: "#vault", author: "ada", account: "ada", body: "launch secret", at: Date.UTC(2026, 10, 4, 12, 1, 0) });

  const unauth = await get("/api/search?q=launch");
  expect(unauth.status).toBe(401);
  expect(unauth.headers.get("Cache-Control")).toBe("private, no-store");

  const agentRes = await get("/api/search?q=launch", "robo-token");
  expect(agentRes.status).toBe(403);

  const adaRes = await get("/api/search?q=launch", "ada-token");
  expect(adaRes.status).toBe(200);
  expect(adaRes.headers.get("Cache-Control")).toBe("private, no-store");
  const adaBody = await adaRes.json() as { hits: { id: string }[]; total: number; more: boolean };
  expect(adaBody.total).toBe(2);
  expect(adaBody.hits.map((h) => h.id)).toEqual(["r2", "r1"]);

  const eveRes = await get("/api/search?q=launch", "eve-token");
  expect(eveRes.status).toBe(200);
  const eveBody = await eveRes.json() as { hits: { id: string }[]; total: number };
  expect(eveBody.total).toBe(1);
  expect(eveBody.hits.map((h) => h.id)).toEqual(["r1"]);
});
