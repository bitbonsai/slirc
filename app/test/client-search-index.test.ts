// The device's own search index: words written by the message pipeline, the queries over them, and
// the background backfill that fills them newest-first.
import { afterEach, expect, test } from "bun:test";
import "fake-indexeddb/auto";

import type { CompleteBatch, Message } from "../client/model.ts";
const { ClientDatabase, searchDocId } = await import("../client/db.ts");
const { conversationId } = await import("../client/model.ts");
const { createSyncEngine } = await import("../client/sync.ts");
const { createSearchIndexer, noteUserActivity, searchIndexed, SEARCH_INDEX_ACTIVITY_EVENT } = await import("../client/search-index.ts");
const { parseGlobalSearchQuery } = await import("../client/search.ts");
import type { HistorySlice, SyncEngine } from "../client/sync.ts";
import type { SearchTarget } from "../client/search-index.ts";

const dbs: InstanceType<typeof ClientDatabase>[] = [];

function openDb(accountId: string) {
  const db = new ClientDatabase({ instance: "https://slirc.test", accountId, account: "alice" });
  dbs.push(db);
  return db;
}

afterEach(async () => {
  for (const db of dbs.splice(0)) await db.delete();
});

let seq = 0;

function message(room: string, overrides: Partial<Message> & { text: string }): Message {
  seq += 1;
  return {
    id: `local-${seq}`,
    serverId: `srv-${seq}`,
    conversationId: room,
    authorAccount: "alice",
    authorNick: "Alice",
    time: new Date(Date.parse("2026-11-01T10:00:00.000Z") + seq * 60_000).toISOString(),
    state: "confirmed",
    ...overrides,
  };
}

async function store(db: InstanceType<typeof ClientDatabase>, room: string, messages: Message[]): Promise<void> {
  const batch: CompleteBatch = { conversationId: room, events: messages.map((message) => ({ type: "message", message })), complete: true };
  await db.applyBatch(batch);
}

const GENERAL = conversationId("room", "#general");
const TEA = conversationId("room", "#tea");
const DM_ADA = conversationId("dm", "#dm-ada-alice");

function targets(overrides: Partial<SearchTarget>[] = []): SearchTarget[] {
  const base: SearchTarget[] = [
    { conversationId: GENERAL, channel: "#general", label: "#general", isDirect: false, directNick: "", blocked: false },
    { conversationId: TEA, channel: "#tea", label: "#tea", isDirect: false, directNick: "", blocked: false },
    { conversationId: DM_ADA, channel: "#dm-ada-alice", label: "@Ada", isDirect: true, directNick: "Ada", blocked: false },
  ];
  for (const patch of overrides) {
    const row = base.find((item) => item.conversationId === patch.conversationId);
    if (row) Object.assign(row, patch);
  }
  return base;
}

test("live messages land in the word index and queries narrow by word, in:, from: and kind", async () => {
  const db = openDb("acct-index-query");
  await store(db, GENERAL, [
    message(GENERAL, { text: "deploying the release today" }),
    message(GENERAL, { text: "look at https://example.com/notes" }),
    message(GENERAL, { text: "the screenshot https://example.com/a.png" }),
  ]);
  await store(db, TEA, [message(TEA, { text: "deploying tea", authorAccount: "bob", authorNick: "Bob" })]);
  await store(db, DM_ADA, [message(DM_ADA, { text: "deploying later, Ada", authorAccount: "ada", authorNick: "Ada" })]);

  const deploy = await searchIndexed(db, targets(), parseGlobalSearchQuery("deploying"));
  expect(deploy.total).toBe(3);
  // Newest first: the DM message was stored last, so it leads.
  expect(deploy.rows.map((row) => row.channel)).toEqual(["#dm-ada-alice", "#tea", "#general"]);
  expect(deploy.rows[0]).toMatchObject({ isDirect: true, directNick: "Ada", channelLabel: "@Ada", authorNick: "Ada" });

  const scoped = await searchIndexed(db, targets(), parseGlobalSearchQuery("deploying in:#tea"));
  expect(scoped.rows.map((row) => row.channel)).toEqual(["#tea"]);

  const byPeer = await searchIndexed(db, targets(), parseGlobalSearchQuery("deploying in:@ada"));
  expect(byPeer.rows.map((row) => row.channelLabel)).toEqual(["@Ada"]);

  const written = await searchIndexed(db, targets(), parseGlobalSearchQuery("deploying from:@bob"));
  expect(written.rows.map((row) => row.authorNick)).toEqual(["Bob"]);

  // Two words must both match, so the OR of the multiEntry index is narrowed by hand.
  expect((await searchIndexed(db, targets(), parseGlobalSearchQuery("deploying release"))).rows.map((row) => row.text)).toEqual(["deploying the release today"]);

  expect((await searchIndexed(db, targets(), parseGlobalSearchQuery("", { }), { kind: "images" })).rows.map((row) => row.text)).toEqual(["the screenshot https://example.com/a.png"]);
  expect((await searchIndexed(db, targets(), parseGlobalSearchQuery("", { }), { kind: "links" })).total).toBe(1);
  expect((await searchIndexed(db, targets(), parseGlobalSearchQuery("deploying"), { blocked: ["ada"] })).total).toBe(2);
});

test("a blocked conversation and a dropped authorization are not searched", async () => {
  const db = openDb("acct-index-scope");
  await store(db, DM_ADA, [message(DM_ADA, { text: "secret plan" })]);
  await store(db, GENERAL, [message(GENERAL, { text: "secret plan" })]);

  const blocked = await searchIndexed(db, targets([{ conversationId: DM_ADA, blocked: true }]), parseGlobalSearchQuery("secret"));
  expect(blocked.rows.map((row) => row.channel)).toEqual(["#general"]);

  // The DM grant is gone from the authorized set entirely.
  const withoutDm = targets().filter((target) => target.conversationId !== DM_ADA);
  expect((await searchIndexed(db, withoutDm, parseGlobalSearchQuery("secret"))).total).toBe(1);

  // A query with no words and no filter is not a dump of the whole cache.
  expect((await searchIndexed(db, targets(), parseGlobalSearchQuery("   "))).total).toBe(0);
});

test("redaction removes a search-only backfill and blocks reindexing", async () => {
  const db = openDb("acct-index-backfill-redact");
  const original = message(GENERAL, { text: "backfilled secret" });
  const events = [{ type: "message", message: original }] as const;
  await db.indexSearchEvents(GENERAL, events);
  expect(await db.messages.count()).toBe(0);
  expect(await db.searchDocs.count()).toBe(1);

  await db.applyBatch({ conversationId: GENERAL, events: [{ type: "redaction", conversationId: GENERAL, serverId: original.serverId! }], complete: true });
  expect(await db.searchDocs.count()).toBe(0);
  await db.indexSearchEvents(GENERAL, events);
  expect(await db.searchDocs.count()).toBe(0);
});

test("history reconciliation prunes only the missing message's search doc", async () => {
  const db = openDb("acct-index-prune");
  const gone = message(GENERAL, { text: "gone" });
  const kept = message(GENERAL, { text: "kept" });
  await store(db, GENERAL, [gone, kept]);
  expect(await db.searchDocs.count()).toBe(2);

  await db.applyBatch({ conversationId: GENERAL, events: [{ type: "message", message: kept }], complete: true, window: {} });
  expect(await db.messages.get(gone.id)).toBeUndefined();
  expect(await db.searchDocs.toCollection().primaryKeys()).toEqual([searchDocId(GENERAL, kept.serverId!)]);
});

test("a redaction removes the doc and an edit replaces the old body", async () => {
  const db = openDb("acct-index-redact");
  const original = message(GENERAL, { text: "please delete this secret" });
  await store(db, GENERAL, [original]);
  expect(await db.searchDocs.get(searchDocId(GENERAL, original.serverId!))).toBeTruthy();

  await db.applyBatch({ conversationId: GENERAL, events: [{ type: "redaction", conversationId: GENERAL, serverId: original.serverId! }], complete: true });
  expect(await db.searchDocs.get(searchDocId(GENERAL, original.serverId!))).toBeUndefined();
  expect((await searchIndexed(db, targets(), parseGlobalSearchQuery("secret"))).total).toBe(0);

  const edit = message(GENERAL, { text: "please delete this notice", replaces: original.serverId });
  await store(db, GENERAL, [edit]);
  await store(db, GENERAL, [original]);
  expect((await db.messages.get(original.id))?.text).toBe("");
  expect((await searchIndexed(db, targets(), parseGlobalSearchQuery("secret"))).total).toBe(0);
  expect((await searchIndexed(db, targets(), parseGlobalSearchQuery("notice"))).total).toBe(1);
});

test("indexHistory asks CHATHISTORY BEFORE and stores docs without message rows", async () => {
  const db = openDb("acct-index-history");
  const sent: string[] = [];
  const engine = createSyncEngine({ db, send: (line) => { sent.push(line); return true; }, pageLimit: 2, namesProbeMs: 0 });
  engine.recover([{ conversationId: GENERAL, wireTarget: "#general", kind: "room" }]);
  engine.push(":ergo 001 alice :welcome\r\n");
  engine.push(":alice!u@h JOIN #general\r\n");
  await engine.whenIdle();
  engine.push("BATCH +h1 chathistory #general\r\nBATCH -h1\r\n");
  await engine.whenIdle();
  expect(engine.isReady(GENERAL)).toBe(true);

  sent.length = 0;
  const slice = engine.indexHistory(GENERAL, undefined, 200);
  await Bun.sleep(10);
  expect(sent).toEqual(["CHATHISTORY BEFORE #general * 200"]);
  engine.push(
    "BATCH +i1 chathistory #general\r\n" +
    "@batch=i1;msgid=old1;time=2026-10-01T09:00:00.000Z;account=bob :bob!u@h PRIVMSG #general :older one\r\n" +
    "@batch=i1;msgid=old2;time=2026-10-01T09:01:00.000Z;account=bob :bob!u@h PRIVMSG #general :older two\r\n" +
    "BATCH -i1\r\n",
  );
  const page = await slice;
  // Two lines for a 200-line request is the end of the conversation's history.
  expect(page).toMatchObject({ loaded: 2, hasMore: false, oldest: { msgid: "old1", time: "2026-10-01T09:00:00.000Z" } });
  // Docs only: the transcript window is untouched.
  expect(await db.messages.count()).toBe(0);
  expect((await searchIndexed(db, targets(), parseGlobalSearchQuery("older"))).total).toBe(2);

  // A conversation with a page in flight rejects a second request instead of racing the first.
  sent.length = 0;
  void engine.indexHistory(GENERAL, "2026-10-01T09:00:00.000Z", 500);
  await Bun.sleep(10);
  expect(await engine.indexHistory(GENERAL, "2026-10-01T09:00:00.000Z", 500)).toBeNull();
});

function fakeSync(pages: Map<string, HistorySlice[]>) {
  const calls: { conversationId: string; anchor?: string; limit: number }[] = [];
  const engine = {
    calls,
    isAuthenticated: () => true,
    isReady: () => true,
    indexHistory: async (id: string, anchor: string | undefined, limit: number) => {
      calls.push({ conversationId: id, anchor, limit });
      return pages.get(id)?.shift() ?? null;
    },
  };
  return { calls, engine: engine as unknown as SyncEngine };
}

function slice(loaded: number, time: string, hasMore = true): HistorySlice {
  return { loaded, oldest: { msgid: `m-${time}`, time }, hasMore };
}

async function settle(indexer: { status(): { running: boolean } }): Promise<void> {
  for (let step = 0; step < 200; step++) {
    if (!indexer.status().running) return;
    await Bun.sleep(5);
  }
  throw new Error("indexer did not settle");
}

test("readiness wakes the indexer for a late first room and again after that room finishes", async () => {
  const db = openDb("acct-late");
  const ready = new Set<string>();
  const { calls, engine } = fakeSync(new Map([
    [GENERAL, [slice(1, "2026-10-01T00:00:00.000Z", false)]],
    [TEA, [slice(2, "2026-10-02T00:00:00.000Z", false)]],
  ]));
  engine.isReady = (id) => ready.has(id);
  const indexer = createSearchIndexer({
    db: () => db, sync: () => engine, paceMs: 0,
    conversations: () => [{ conversationId: GENERAL, wireTarget: "#general" }, { conversationId: TEA, wireTarget: "#tea" }],
  });
  indexer.start();
  await settle(indexer);
  expect(calls).toHaveLength(0);
  for (const id of [GENERAL, TEA]) {
    ready.add(id);
    indexer.start();
    await settle(indexer);
    expect(calls.map((call) => call.conversationId)).toEqual([...ready]);
  }
  indexer.start();
  expect(indexer.status()).toMatchObject({ running: false, indexed: 3, capped: false });
  indexer.stop();
});

test("six months exposes more() below the message budget and resumes at the oldest page", async () => {
  const db = openDb("acct-horizon");
  const { calls, engine } = fakeSync(new Map([[GENERAL, [
    slice(200, "2026-04-01T00:00:00.000Z"), slice(1, "2026-03-01T00:00:00.000Z", false),
  ]]]));
  const indexer = createSearchIndexer({
    db: () => db, sync: () => engine, paceMs: 0,
    conversations: () => [{ conversationId: GENERAL, wireTarget: "#general" }],
    now: () => Date.parse("2026-11-15T00:00:00.000Z"),
  });
  indexer.start();
  await settle(indexer);
  expect(indexer.status()).toMatchObject({ indexed: 200, capped: true });
  indexer.more();
  await settle(indexer);
  expect(calls[1]?.anchor).toBe("2026-03-31T23:59:59.999Z");
  expect(indexer.status()).toMatchObject({ indexed: 201, capped: false });
  indexer.stop();
});

test("the indexer walks newest-first in waves, persists cursors, caps, and more() extends the cap", async () => {
  const db = openDb("acct-index-run");
  const pages = new Map<string, HistorySlice[]>([
    [GENERAL, [slice(200, "2026-10-01T00:00:00.000Z"), slice(500, "2026-09-01T00:00:00.000Z"), slice(500, "2026-08-01T00:00:00.000Z")]],
    [TEA, [slice(3, "2026-10-05T00:00:00.000Z", false)]],
  ]);
  const { calls, engine } = fakeSync(pages);
  const seen: { percent: number; running: boolean }[] = [];
  const indexer = createSearchIndexer({
    db: () => db,
    sync: () => engine,
    conversations: () => [
      { conversationId: GENERAL, wireTarget: "#general", kind: "room" },
      { conversationId: TEA, wireTarget: "#tea", kind: "room" },
      { conversationId: conversationId("thread", "#t-general"), wireTarget: "#t-general", kind: "thread" },
    ],
    onChange: (status) => seen.push({ percent: status.percent, running: status.running }),
    paceMs: 0,
    retryMs: 0,
    budget: 1200,
    now: () => Date.parse("2026-11-15T00:00:00.000Z"),
  });
  indexer.start();
  await settle(indexer);

  // Threads are not backfilled: they duplicate their parent's history.
  expect(calls.map((call) => call.conversationId)).toEqual([GENERAL, TEA, GENERAL, GENERAL]);
  // The newest page is the smaller first page; the rest are full waves anchored just before the oldest.
  expect(calls.map((call) => call.limit)).toEqual([200, 200, 500, 500]);
  expect(calls[2]!.anchor).toBe("2026-09-30T23:59:59.999Z");

  const stored = await db.searchCursors.toArray();
  expect(stored.find((cursor) => cursor.conversationId === GENERAL)).toMatchObject({ indexed: 1200 });
  expect(stored.find((cursor) => cursor.conversationId === TEA)).toMatchObject({ indexed: 3, done: true });
  expect(indexer.status()).toMatchObject({ running: false, capped: true, indexed: 1203, percent: 100 });
  expect(stored.find((cursor) => cursor.conversationId === TEA)).toMatchObject({ exhausted: true });
  expect(seen.at(-1)?.running).toBe(false);

  // Past the cap: ask again, and the room pages once more.
  pages.set(GENERAL, [slice(10, "2026-07-01T00:00:00.000Z", false)]);
  calls.length = 0;
  indexer.more();
  await settle(indexer);
  expect(indexer.status().capped).toBe(false);
  expect(calls.map((call) => call.conversationId)).toContain(GENERAL);
  indexer.stop();
});

test("the backfill holds off while the person is sending", async () => {
  const db = openDb("acct-index-quiet");
  const pages = new Map<string, HistorySlice[]>([[GENERAL, [slice(20, "2026-10-01T00:00:00.000Z")]]]);
  const { calls, engine } = fakeSync(pages);
  const indexer = createSearchIndexer({
    db: () => db,
    sync: () => engine,
    conversations: () => [{ conversationId: GENERAL, wireTarget: "#general", kind: "room" }],
    paceMs: 40,
    retryMs: 0,
    quietMs: 200,
    budget: 10,
  });
  indexer.start();
  await settle(indexer);
  expect(calls.length).toBe(1);
  expect(indexer.status().capped).toBe(true);

  pages.set(GENERAL, [slice(20, "2026-08-01T00:00:00.000Z", false)]);
  calls.length = 0;
  // The person is typing: the backfill must wait out the quiet window before it starts again.
  noteUserActivity();
  indexer.more();
  // Inside the quiet window nothing is asked for.
  await Bun.sleep(80);
  expect(calls.length).toBe(0);
  await Bun.sleep(220);
  expect(calls.length).toBeGreaterThan(0);
  indexer.stop();
  expect(SEARCH_INDEX_ACTIVITY_EVENT).toBe("slirc:user-activity");
});
