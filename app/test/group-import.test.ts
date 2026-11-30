import "./fixture.ts";

import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { copyFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, mock, test } from "bun:test";

// Group import: a real export zip (built by the exporter from a fake history) goes into an empty
// app database and into a history database with Ergo's own schema. Ergo is stubbed, so this proves
// the checks, the renaming, the rows and that a second run adds nothing, not Ergo reading them back.
const created: string[] = [];
const grants = await import("../src/grants.ts");
mock.module("../src/grants.ts", () => ({
  ...grants,
  createChannel: async (channel: string, owner: string, visibility: string) => { created.push(`${channel} ${owner} ${visibility}`); },
  setChannelTopic: async () => {},
  readPrivateChannelMode: async () => null,
  operClient: async () => { throw new Error("no Ergo in tests"); },
}));
const adminOps = await import("../src/admin-ops.ts");
mock.module("../src/admin-ops.ts", () => ({ ...adminOps, opAdmins: async () => {} }));

process.env.IRC_CHANNEL = "#lobby";
const { db } = await import("../src/db.ts");
const { app } = await import("../src/server.ts");
// GitHub is never asked from this file: the routes get a fetch that is always offline.
(await import("../src/routes/channel-groups.ts")).setGroupGithubFetch((async () => { throw new Error("offline"); }) as never);
const { buildGroupExport } = await import("../src/group-export.ts");
const { importGroupChannels } = await import("../src/group-import.ts");
const { importHistory, goTime, nanotimeOf, openHistoryDb } = await import("../src/group-import-history.ts");
const { readPlan } = await import("../src/group-import-plan.ts");
const { ZipReader } = await import("../src/zip-reader.ts");
const { ZipWriter } = await import("../src/zip-writer.ts");
const { channelGroup } = await import("../src/channel-groups.ts");
const { parseLine } = await import("../src/irc.ts");

const work = mkdtempSync(join(tmpdir(), "slirc-import-test-"));
const sha = (value: string) => createHash("sha256").update(value).digest("hex");
db.query("INSERT OR IGNORE INTO sessions (token_hash, nick, created_at) VALUES (?, 'bitbonsai', ?)").run(sha("admin-session"), Date.now());
const adminHeaders = { Cookie: "slirc_session=admin-session", Origin: "https://app.example.test", "Content-Type": "application/json", "X-Slirc-Admin": "1" };

const T = "2026-11-02T10:00:00.123Z";
const history: Record<string, string[][]> = {
  "#halloy-general": [[
    "@msgid=m1;time=2026-11-01T09:01:00.000Z;account=ada;+slirc/cid=c1 :ada!u@198.51.100.7 PRIVMSG #halloy-general :hello <b> & co",
    `@msgid=m3;time=${T};account=ada;+slirc/cid=c3 :ada!u@h BATCH +b1 draft/multiline #halloy-general`,
    "@batch=b1 :ada!u@h PRIVMSG #halloy-general :first line",
    "@batch=b1;draft/multiline-concat :ada!u@h PRIVMSG #halloy-general : and more",
    `@msgid=m4;time=${T};account=bob;+draft/reply=m1;+draft/react=👍 :bob!u@h TAGMSG #halloy-general`,
    `@msgid=m5;time=${T};account=ada;+draft/edit=m1 :ada!u@h PRIVMSG #halloy-general :hello, edited`,
    "@msgid=m6;time=2026-11-02T10:03:00Z :guest!u@h NOTICE #halloy-general :a notice",
  ]],
  "#t-pub": [["@msgid=t1;time=2026-11-03T09:00:00.500Z;account=bob;+draft/reply=m1 :bob!u@h PRIVMSG #t-pub :in the thread"]],
};
const read = (channel: string) => (async function* () { for (const page of history[channel] ?? []) yield page.map((raw) => parseLine(raw)); })();

// The source instance: a group with a thread, an upload and a reply thread, exported for real.
async function exportZip(): Promise<string> {
  db.exec("DELETE FROM channel_group_members; DELETE FROM channel_groups; DELETE FROM channels; DELETE FROM channel_members; DELETE FROM threads; DELETE FROM uploads; DELETE FROM reply_threads; DELETE FROM reply_thread_msgs");
  const made = await app.request("/api/admin/groups", { method: "POST", headers: adminHeaders, body: JSON.stringify({ slug: "halloy", name: "Halloy", description: "An IRC client", repo: "squidowl/halloy" }) });
  expect(made.status).toBe(201);
  db.query("INSERT INTO channels (channel, owner, visibility, created_at) VALUES ('#t-pub', 'bitbonsai', 'workspace', 1)").run();
  db.query("INSERT INTO threads (channel, parent, root, title, url, root_nick, root_text, root_time, created_by, created_at, last_activity) VALUES ('#t-pub', '#halloy-general', 'm1', 'Public thread', '', 'ada', 'hello', '2026-11-01T09:01:00.000Z', 'ada', 5, 5)").run();
  db.query("INSERT INTO uploads (id, nick, channel, kind, mime, data, created_at, width, height) VALUES ('upGeneral', 'ada', '#halloy-general', 'image', 'image/png', ?, 10, 2, 3)").run(new Uint8Array([1, 2, 3, 4]));
  db.query("INSERT INTO reply_threads (root_msgid, channel, root_author) VALUES ('m1', '#halloy-general', 'ada')").run();
  db.query("INSERT INTO reply_thread_msgs (msgid, root_msgid, nick, at) VALUES ('m7', 'm1', 'bob', 20)").run();
  const built = await buildGroupExport("halloy", { host: "old.example.test", read });
  const path = join(work, `export-${Math.random().toString(16).slice(2)}.zip`);
  await copyFile(built.path, path);
  await built.cleanup();
  return path;
}

// The fresh instance: nothing but the owner's account.
function freshApp(): void {
  created.length = 0;
  db.exec("DELETE FROM channel_group_members; DELETE FROM channel_groups; DELETE FROM channels; DELETE FROM channel_members; DELETE FROM threads; DELETE FROM uploads; DELETE FROM reply_threads; DELETE FROM reply_thread_msgs");
}

// An empty history database as Ergo v2.19.1 creates it.
function ergoDb(version = "2"): string {
  const path = join(work, `ergo-${Math.random().toString(16).slice(2)}.db`);
  const ergo = new Database(path);
  ergo.exec(`PRAGMA journal_mode = WAL;
    CREATE TABLE metadata (key_name TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE history (id INTEGER PRIMARY KEY AUTOINCREMENT, data BLOB NOT NULL, msgid TEXT NOT NULL);
    CREATE INDEX idx_history_msgid ON history(msgid);
    CREATE TABLE sequence (history_id INTEGER NOT NULL PRIMARY KEY, target TEXT NOT NULL, nanotime INTEGER NOT NULL);
    CREATE INDEX idx_sequence_target_nanotime ON sequence(target, nanotime);
    INSERT INTO metadata VALUES ('db.version', '${version}'), ('db.minorversion', '2');`);
  ergo.close();
  return path;
}
const rows = (path: string, target: string) => {
  const ergo = new Database(path);
  try {
    return (ergo.query("SELECT h.msgid, CAST(h.data AS TEXT) AS data, typeof(h.data) AS kind, CAST(s.nanotime AS TEXT) AS nanotime FROM history h JOIN sequence s ON s.history_id = h.id WHERE s.target = ? ORDER BY s.nanotime").all(target) as { msgid: string; data: string; kind: string; nanotime: string }[]);
  } finally { ergo.close(); }
};
async function zipOf(files: Record<string, string>): Promise<string> {
  const path = join(work, `made-${Math.random().toString(16).slice(2)}.zip`);
  const zip = new ZipWriter(Bun.file(path).writer());
  for (const [name, content] of Object.entries(files)) await zip.file(name, content);
  await zip.finish();
  return path;
}
const manifest = (patch: Record<string, unknown> = {}) => JSON.stringify({
  format: "slirc-group-export", version: 1, group: { slug: "halloy", name: "Halloy" },
  channels: [{ channel: "#halloy-general", name: "general", file: "channels/halloy-general.jsonl" }], threads: [], ...patch,
});
const planOf = async (path: string, keepNames = false) => { const zip = await ZipReader.open(path); try { return await readPlan(zip, { keepNames }); } finally { await zip.close(); } };

let exported = "";
beforeEach(async () => { exported = await exportZip(); freshApp(); });

describe("reading the zip", () => {
  test("channels lose the group's prefix unless names are kept; threads keep theirs", async () => {
    const plan = await planOf(exported);
    expect(plan.channels.map((channel) => [channel.source, channel.target])).toEqual([
      ["#halloy-general", "#general"], ["#halloy-feedback", "#feedback"], ["#halloy-issues", "#issues"], ["#halloy-prs", "#prs"], ["#halloy-discussions", "#discussions"],
    ]);
    expect(plan.threads.map((thread) => [thread.channel, thread.parent, thread.root])).toEqual([["#t-pub", "#general", "m1"]]);
    expect(plan.target("#halloy-issues")).toBe("#issues");
    expect(plan.target("#elsewhere")).toBeNull();
    const kept = await planOf(exported, true);
    expect(kept.channels[0]!.target).toBe("#halloy-general");
    expect(kept.threads[0]!.parent).toBe("#halloy-general");
  });

  test("an unknown format, a newer version or an untidy zip is refused", async () => {
    const file = { "channels/halloy-general.jsonl": "" };
    await expect(planOf(await zipOf({ "hello.txt": "hi" }))).rejects.toThrow("no manifest.json");
    await expect(planOf(await zipOf({ ...file, "manifest.json": manifest({ format: "something-else" }) }))).rejects.toThrow("not a Slirc project export");
    await expect(planOf(await zipOf({ ...file, "manifest.json": manifest({ version: 2 }) }))).rejects.toThrow("format version 2");
    await expect(planOf(await zipOf({ ...file, "manifest.json": manifest({ group: { slug: "../etc" } }) }))).rejects.toThrow("project name is not valid");
    await expect(planOf(await zipOf({ ...file, "manifest.json": manifest(), "../../etc/passwd": "x" }))).rejects.toThrow("does not name");
    await expect(planOf(await zipOf({ ...file, "manifest.json": manifest(), "uploads/../../x": "x" }))).rejects.toThrow("does not name");
    await expect(planOf(await zipOf({ ...file, "manifest.json": manifest(), "notes.txt": "x" }))).rejects.toThrow("does not name");
    await expect(planOf(await zipOf({ "manifest.json": manifest() }))).rejects.toThrow("not in the zip");
    for (const channel of [
      { channel: "#other-general", name: "general", file: "channels/other-general.jsonl" },
      { channel: "#halloy-general", name: "general", file: "channels/../manifest.json" },
      { channel: "#halloy-general", name: "nope", file: "channels/halloy-general.jsonl" },
      { channel: "#halloy-BAD NAME", name: "BAD NAME", file: "channels/halloy-BAD NAME.jsonl" },
    ]) await expect(planOf(await zipOf({ ...file, "manifest.json": manifest({ channels: [channel] }) }))).rejects.toThrow(/not a valid channel|unexpected file/);
    // #halloy-t-x would become #t-x, a name only threads may have.
    await expect(planOf(await zipOf({ "channels/halloy-t-x.jsonl": "", "manifest.json": manifest({ channels: [{ channel: "#halloy-t-x", name: "t-x", file: "channels/halloy-t-x.jsonl" }] }) }))).rejects.toThrow("--keep-names");
    await expect(planOf(await zipOf({ ...file, "threads/t-a.jsonl": "", "manifest.json": manifest({ threads: [{ channel: "#t-a", parent: "#halloy-nope", root: "m1", file: "threads/t-a.jsonl" }] }) }))).rejects.toThrow("not in the export");
    await expect(planOf(await zipOf({ ...file, "threads/t-a.jsonl": "", "manifest.json": manifest({ threads: [{ channel: "#dm-a-b", parent: "#halloy-general", root: "m1", file: "threads/t-a.jsonl" }] }) }))).rejects.toThrow("not a valid thread");
  });
});

describe("history", () => {
  test("times print the way Ergo prints them", () => {
    expect(goTime(nanotimeOf("2026-11-29T17:21:54.306490650Z")!)).toBe("2026-11-29T17:21:54.30649065Z");
    expect(goTime(nanotimeOf("2026-11-02T10:03:00Z")!)).toBe("2026-11-02T10:03:00Z");
    expect(goTime(nanotimeOf("2026-11-02T10:00:00.120Z")!)).toBe("2026-11-02T10:00:00.12Z");
    expect(nanotimeOf("2026-11-02T10:00:00.123Z")).toBe(1793613600123000000n);
    for (const bad of ["yesterday", "2026-11-02 10:00:00Z", "2026-13-45T10:00:00Z", ""]) expect(nanotimeOf(bad)).toBeNull();
  });

  test("rows are what Ergo writes itself: one item and one sequence row per message", async () => {
    const path = ergoDb();
    expect(await importHistory(exported, path, { ergoStopped: true })).toEqual([
      { channel: "#general", written: 5, present: 0, invalid: 0 }, { channel: "#feedback", written: 0, present: 0, invalid: 0 }, { channel: "#issues", written: 0, present: 0, invalid: 0 },
      { channel: "#prs", written: 0, present: 0, invalid: 0 }, { channel: "#discussions", written: 0, present: 0, invalid: 0 }, { channel: "#t-pub", written: 1, present: 0, invalid: 0 },
    ]);
    const general = rows(path, "#general");
    expect(general.map((row) => row.msgid)).toEqual(["m1", "m3", "m4", "m5", "m6"]);
    expect(general.every((row) => row.kind === "blob")).toBe(true);
    // Byte for byte the shape of a native row, with Go's HTML escapes, key order and null fields.
    const lt = String.fromCharCode(92) + "u003c", gt = String.fromCharCode(92) + "u003e", amp = String.fromCharCode(92) + "u0026";
    expect(general[0]!.data).toBe(`{"Type":1,"Nick":"ada!~u@imported.invalid","AccountName":"ada","Message":{"Message":"hello ${lt}b${gt} ${amp} co","Msgid":"m1","Split":null,"Time":"2026-11-01T09:01:00Z"},"Tags":{"+slirc/cid":"c1"},"Params":[""]}`);
    expect(general[1]!.data).toBe('{"Type":1,"Nick":"ada!~u@imported.invalid","AccountName":"ada","Message":{"Message":"","Msgid":"m3","Split":[{"Message":"first line","Concat":false},{"Message":" and more","Concat":true}],"Time":"2026-11-02T10:00:00.123Z"},"Tags":{"+slirc/cid":"c3"},"Params":[""]}');
    expect(general[2]!.data).toBe('{"Type":8,"Nick":"bob!~u@imported.invalid","AccountName":"bob","Message":{"Message":"","Msgid":"m4","Split":null,"Time":"2026-11-02T10:00:00.123000001Z"},"Tags":{"+draft/react":"👍","+draft/reply":"m1"},"Params":[""]}');
    expect(JSON.parse(general[3]!.data)).toMatchObject({ Type: 1, Message: { Message: "hello, edited", Time: "2026-11-02T10:00:00.123000002Z" }, Tags: { "+draft/edit": "m1" } });
    expect(JSON.parse(general[4]!.data)).toMatchObject({ Type: 2, Nick: "guest!~u@imported.invalid", AccountName: "*", Tags: null, Message: { Message: "a notice", Time: "2026-11-02T10:03:00Z" } });
    // Three messages in one millisecond stay in file order, a nanosecond apart, and every
    // nanotime is the row's own Time.
    expect(general.map((row) => row.nanotime)).toEqual(["1793523660000000000", "1793613600123000000", "1793613600123000001", "1793613600123000002", "1793613780000000000"]);
    for (const row of general) expect(nanotimeOf(JSON.parse(row.data).Message.Time)!.toString()).toBe(row.nanotime);
    expect(rows(path, "#t-pub").map((row) => row.msgid)).toEqual(["t1"]);
    expect(rows(path, "#halloy-general")).toEqual([]);
    // No host from the old server is ever written.
    expect(general.map((row) => row.data).join("")).not.toContain("198.51.100.7");
  });

  test("a second run writes nothing, and kept names go to the kept channels", async () => {
    const path = ergoDb();
    await importHistory(exported, path, { ergoStopped: true });
    const again = await importHistory(exported, path, { ergoStopped: true });
    expect(again[0]).toEqual({ channel: "#general", written: 0, present: 5, invalid: 0 });
    expect(rows(path, "#general")).toHaveLength(5);
    const kept = ergoDb();
    expect((await importHistory(exported, kept, { ergoStopped: true, keepNames: true }))[0]!.channel).toBe("#halloy-general");
    expect(rows(kept, "#halloy-general")).toHaveLength(5);
  });

  test("a time already used in the channel is stepped over, and bad lines are skipped, not written", async () => {
    const path = ergoDb();
    const ergo = new Database(path);
    ergo.query("INSERT INTO history (data, msgid) VALUES (?, 'native1')").run(Buffer.from("{}"));
    ergo.query("INSERT INTO sequence (history_id, target, nanotime) VALUES (1, '#general', ?)").run(1793613600123000000n);
    ergo.close();
    const line = (patch: Record<string, unknown>) => JSON.stringify({ msgid: "x1", time: T, account: "ada", nick: "ada", command: "PRIVMSG", text: "ok", tags: {}, ...patch });
    const zip = await zipOf({ "manifest.json": manifest(), "channels/halloy-general.jsonl": [
      line({}), "not json", line({ msgid: "x2", command: "JOIN" }), line({ msgid: "bad id!" }), line({ msgid: "x3", time: "soon" }),
      line({ msgid: "x4", nick: "a b" }), line({ msgid: "x5", text: "two" + String.fromCharCode(13, 10) + "lines" }), line({ msgid: "x6", command: "TAGMSG", text: "", tags: {} }),
      line({ msgid: "x7", tags: { "+ok": "1", "server-only": "2", batch: "9", "+bad key": "3" } }),
    ].join("\n") + "\n" });
    expect(await importHistory(zip, path, { ergoStopped: true })).toEqual([{ channel: "#general", written: 3, present: 0, invalid: 6 }]);
    const written = rows(path, "#general").filter((row) => row.msgid !== "native1");
    expect(written.map((row) => [row.msgid, row.nanotime])).toEqual([["x1", "1793613600123000001"], ["x5", "1793613600123000002"], ["x7", "1793613600123000003"]]);
    expect(JSON.parse(written[1]!.data).Message.Message).toBe("two  lines");
    expect(JSON.parse(written[2]!.data).Tags).toEqual({ "+ok": "1" });
  });

  test("it refuses unless Ergo is said to be stopped, for another version, and while the file is open elsewhere", async () => {
    const path = ergoDb();
    await expect(importHistory(exported, path, { ergoStopped: false })).rejects.toThrow("only while Ergo is stopped");
    await expect(importHistory(exported, join(work, "missing.db"), { ergoStopped: true })).rejects.toThrow("does not exist");
    await expect(importHistory(exported, ergoDb("3"), { ergoStopped: true })).rejects.toThrow("version 3.2");
    expect(rows(path, "#general")).toEqual([]);
    // A running Ergo keeps a connection open, which holds a lock on the file.
    const held = new Database(path);
    held.exec("BEGIN; SELECT * FROM history");
    try { expect(() => openHistoryDb(path)).toThrow("Ergo must be stopped"); } finally { held.exec("COMMIT"); held.close(); }
  });
});

describe("channels, uploads and threads", () => {
  const run = (keepNames = false) => importGroupChannels(exported, { owner: "bitbonsai", keepNames, settleMs: 0 });

  test("channels and the thread are made, and uploads, threads and reply threads follow their channel", async () => {
    const accounts = db.query("SELECT COUNT(*) AS n FROM accounts").get();
    const report = await run();
    expect(created).toEqual(["#general bitbonsai workspace", "#feedback bitbonsai workspace", "#issues bitbonsai workspace", "#prs bitbonsai workspace", "#discussions bitbonsai workspace", "#t-pub bitbonsai workspace"]);
    expect(report.channels[0]).toEqual({ channel: "#general", from: "#halloy-general", created: true });
    expect(report).toMatchObject({ threads: [{ channel: "#t-pub", parent: "#general", created: true }], uploads: { added: 1, present: 0 }, replyThreads: { roots: 1, messages: 1 }, group: null });
    expect(db.query("SELECT channel, owner, visibility, topic FROM channels WHERE channel = '#general'").get()).toEqual({ channel: "#general", owner: "bitbonsai", visibility: "workspace", topic: "General chat about squidowl/halloy. https://github.com/squidowl/halloy" });
    expect(db.query("SELECT channel, parent, root, title, root_nick FROM threads").all()).toEqual([{ channel: "#t-pub", parent: "#general", root: "m1", title: "Public thread", root_nick: "ada" }]);
    const upload = db.query("SELECT id, nick, channel, kind, mime, data, created_at, width, height FROM uploads").get() as any;
    expect({ ...upload, data: [...upload.data] }).toEqual({ id: "upGeneral", nick: "ada", channel: "#general", kind: "image", mime: "image/png", data: [1, 2, 3, 4], created_at: 10, width: 2, height: 3 });
    expect(db.query("SELECT * FROM reply_threads").all()).toEqual([{ root_msgid: "m1", channel: "#general", root_author: "ada" }]);
    expect(db.query("SELECT * FROM reply_thread_msgs").all()).toEqual([{ msgid: "m7", root_msgid: "m1", nick: "bob", at: 20 }]);
    // Accounts do not travel, and no group is made when names are not kept.
    expect(db.query("SELECT COUNT(*) AS n FROM accounts").get()).toEqual(accounts);
    expect(channelGroup("halloy")).toBeNull();

    created.length = 0;
    const again = await run();
    expect(created).toEqual([]);
    expect(again).toMatchObject({ uploads: { added: 0, present: 1 }, replyThreads: { roots: 0, messages: 0 } });
    expect(again.channels.every((channel) => !channel.created)).toBe(true);
    expect(db.query("SELECT COUNT(*) AS n FROM uploads").get()).toEqual({ n: 1 });
  });

  test("kept names bring the group and its headings along", async () => {
    const report = await run(true);
    expect(report.group).toBe("halloy");
    expect(created[0]).toBe("#halloy-general bitbonsai workspace");
    const group = channelGroup("halloy")!;
    expect(group).toMatchObject({ name: "Halloy", repo: "squidowl/halloy", status: "active" });
    expect(group.channels.map((channel) => channel.channel)).toEqual(["#halloy-general", "#halloy-feedback", "#halloy-issues", "#halloy-prs", "#halloy-discussions"]);
    expect(group.channels[2]).toMatchObject({ heading: "Issues from squidowl/halloy, posted here as they change.", link: "https://github.com/squidowl/halloy/issues" });
    await run(true);
    expect(channelGroup("halloy")!.channels).toHaveLength(5);
  });

  test("an upload id used by another file refuses the whole import", async () => {
    db.query("INSERT INTO uploads (id, nick, channel, kind, mime, data, created_at) VALUES ('upGeneral', 'eve', '#lobby', 'image', 'image/png', ?, 1)").run(new Uint8Array([9, 9]));
    await expect(run()).rejects.toThrow("Upload id upGeneral is already used by another file");
    expect(created).toEqual([]);
    expect(db.query("SELECT COUNT(*) AS n FROM channels").get()).toEqual({ n: 0 });
    expect([...(db.query("SELECT data FROM uploads WHERE id = 'upGeneral'").get() as any).data]).toEqual([9, 9]);
  });

  test("a private channel of the same name, or an unknown owner, refuses before anything changes", async () => {
    db.query("INSERT INTO channels (channel, owner, visibility, created_at) VALUES ('#issues', 'bitbonsai', 'secret', 1)").run();
    await expect(run()).rejects.toThrow("#issues already exists here and is not a public channel");
    expect(created).toEqual([]);
    expect(db.query("SELECT COUNT(*) AS n FROM uploads").get()).toEqual({ n: 0 });
    db.query("UPDATE channels SET visibility = 'workspace' WHERE channel = '#issues'").run();
    // An existing public channel is used as it is.
    const report = await run();
    expect(report.channels.find((channel) => channel.channel === "#issues")).toMatchObject({ created: false });
    expect(created).not.toContain("#issues bitbonsai workspace");
    await expect(importGroupChannels(exported, { owner: "nobody", settleMs: 0 })).rejects.toThrow("No account named nobody");
  });

  test("an upload that is not an image or video, or has no file, is refused", async () => {
    const index = (patch: Record<string, unknown>) => JSON.stringify({ id: "up1", file: "uploads/up1", mime: "image/png", kind: "image", channel: "#halloy-general", nick: "ada", createdAt: 1, ...patch }) + "\n";
    const base = { "manifest.json": manifest(), "channels/halloy-general.jsonl": "" };
    const attempt = async (files: Record<string, string>) => importGroupChannels(await zipOf({ ...base, ...files }), { owner: "bitbonsai", settleMs: 0 });
    await expect(attempt({ "uploads/index.jsonl": index({ mime: "text/html" }), "uploads/up1": "x" })).rejects.toThrow("not an image or a video");
    await expect(attempt({ "uploads/index.jsonl": index({ kind: "icon-512" }), "uploads/up1": "x" })).rejects.toThrow("not an image or a video");
    await expect(attempt({ "uploads/index.jsonl": index({}) })).rejects.toThrow("its file is not in the zip");
    await expect(attempt({ "uploads/index.jsonl": index({ channel: "#dm-a-b" }), "uploads/up1": "x" })).rejects.toThrow("not in the export");
    await expect(attempt({ "uploads/index.jsonl": index({ id: "../up1" }), "uploads/up1": "x" })).rejects.toThrow("not valid");
    expect(created).toEqual([]);
  });
});
