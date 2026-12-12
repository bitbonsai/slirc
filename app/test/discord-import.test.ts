import "./fixture.ts";

import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, test } from "bun:test";

// Discord import: a DiscordChatExporter file is checked, staged and written into a history
// database with Ergo's own schema. Ergo is not running and never is here, so this proves the
// checks, the rows, the reply tags and that a second run adds nothing — not Ergo reading them back.
const work = mkdtempSync(join(tmpdir(), "slirc-discord-import-test-"));
const staged = join(work, "queue");
const dbs = join(work, "dbs");
mkdirSync(dbs, { recursive: true });
process.env.SLIRC_IMPORT_DIR = staged;

process.env.IRC_CHANNEL = "#lobby";
const { db } = await import("../src/db.ts");
const { app } = await import("../src/server.ts");
const { parseDiscordExport, discordRows, discordTime, targetChannel, stageDiscord, readStaged, applyDiscord, drainStaged, stagedDir, doneDir, failedDir } = await import("../src/discord-import.ts");

const ORIGIN = "https://app.example.test";
const sha = (value: string) => createHash("sha256").update(value).digest("hex");
db.query("INSERT OR IGNORE INTO sessions (token_hash, nick, created_at) VALUES (?, 'bitbonsai', ?)").run(sha("admin-session"), Date.now());
const adminHeaders = { Cookie: "slirc_session=admin-session", Origin: ORIGIN, "Content-Type": "application/json", "X-Slirc-Admin": "1" };

const discord = (channel: string, messages: unknown[]) => JSON.stringify({ guild: { name: "Halloy" }, channel: { id: "1", name: channel }, messages });

const exportFile = discord("General 🎉", [
  { id: "9001", timestamp: "2021-08-22T20:11:16.219+00:00", author: { id: "1", name: "Ada Lovelace" }, content: "Hello <@2> and <:wave:555>" },
  { id: "9002", timestamp: "2021-08-22T20:11:20.000+00:00", author: { id: "2", name: "ben" }, content: "hi", reference: { messageId: "9001" } },
  { id: "9003", timestamp: "2021-08-22T20:11:30.000+00:00", author: { id: "2", name: "ben" }, content: "", attachments: [{ url: "https://cdn.discordapp.com/attachments/1/2/shot.png", fileName: "shot.png" }] },
  { id: "9004", timestamp: "2021-08-22T20:11:40.000+00:00", author: { id: "1", name: "Ada Lovelace" }, content: "one\n```ts\nconst x = 1;\n```", reference: { messageId: "7777" } },
  { id: "9005", timestamp: "not a time", author: { id: "3", name: "eve" }, content: "when?" },
  { id: "9002", timestamp: "2021-08-22T20:11:20.500+00:00", author: { id: "2", name: "ben" }, content: "twice" },
]);

function ergoDb(): string {
  const path = join(dbs, `ergo-${Math.random().toString(16).slice(2)}.db`);
  const ergo = new Database(path);
  ergo.exec(`PRAGMA journal_mode = WAL;
    CREATE TABLE metadata (key_name TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE history (id INTEGER PRIMARY KEY AUTOINCREMENT, data BLOB NOT NULL, msgid TEXT NOT NULL);
    CREATE INDEX idx_history_msgid ON history(msgid);
    CREATE TABLE sequence (history_id INTEGER NOT NULL PRIMARY KEY, target TEXT NOT NULL, nanotime INTEGER NOT NULL);
    CREATE INDEX idx_sequence_target_nanotime ON sequence(target, nanotime);
    INSERT INTO metadata VALUES ('db.version', '2'), ('db.minorversion', '2');`);
  ergo.close();
  return path;
}

const rows = (path: string, target: string) => {
  const ergo = new Database(path);
  try {
    return (ergo.query("SELECT h.msgid, CAST(h.data AS TEXT) AS data, CAST(s.nanotime AS TEXT) AS nanotime FROM history h JOIN sequence s ON s.history_id = h.id WHERE s.target = ? ORDER BY s.nanotime").all(target) as { msgid: string; data: string; nanotime: string }[])
      .map((row) => ({ msgid: row.msgid, nanotime: row.nanotime, item: JSON.parse(row.data) }));
  } finally { ergo.close(); }
};

beforeEach(() => { rmSync(staged, { recursive: true, force: true }); });

describe("reading an export", () => {
  test("what the doctor reports", () => {
    const { doctor, channel, messages } = parseDiscordExport(exportFile);
    expect(channel).toBe("#general");
    expect(doctor.source).toBe("General 🎉");
    expect(doctor.ok).toBe(true);
    expect(doctor.messages).toBe(4);
    expect(doctor.skipped).toBe(2);
    expect(doctor.authors).toBe(2);
    expect(doctor.firstAt).toBe("2021-08-22T20:11:16.219Z");
    expect(doctor.lastAt).toBe("2021-08-22T20:11:40Z");
    expect(doctor.replies).toBe(1);
    expect(doctor.unmatchedReplies).toBe(1);
    expect(doctor.attachments).toBe(1);
    expect(doctor.errors).toEqual([]);
    expect(doctor.warnings.join("\n")).toContain("2 of 6 messages were left out");
    expect(doctor.warnings.join("\n")).toContain("Ada Lovelace → Ada-Lovelace");
    expect(doctor.warnings.join("\n")).toContain("not in this export");
    expect(messages.length).toBe(4);
  });

  test("text keeps what IRC can carry and drops what it cannot", () => {
    const { messages } = parseDiscordExport(exportFile);
    // A mention of someone in the export becomes their nick; a custom emoji becomes its name.
    expect(messages[0]!.text).toBe("Hello @ben and :wave:");
    expect(messages[1]!.text).toBe("hi");
    // An attachment-only message is its link, on its own line.
    expect(messages[2]!.text).toBe("https://cdn.discordapp.com/attachments/1/2/shot.png");
    // Newlines stay newlines, and a reply to a message the export does not hold loses the tag.
    expect(messages[3]!.text).toBe("one\n```ts\nconst x = 1;\n```");
    expect(messages[3]!.replyTo).toBeUndefined();
    expect(messages[0]!.nick).toBe("Ada-Lovelace");
  });

  test("a channel name has to be usable, and a channel can be named instead", () => {
    expect(targetChannel("General 🎉")).toBe("#general");
    expect(targetChannel("#Halloy-Issues")).toBe("#halloy-issues");
    expect(targetChannel("🎉")).toBe("");
    expect(parseDiscordExport(discord("🎉", [{ id: "1", timestamp: "2021-08-22T20:11:16Z", author: { name: "ada" }, content: "hi" }])).doctor.ok).toBe(false);
    expect(parseDiscordExport(discord("🎉", [{ id: "1", timestamp: "2021-08-22T20:11:16Z", author: { name: "ada" }, content: "hi" }]), { channel: "#whatever" }).channel).toBe("#whatever");
  });

  test("Discord's own timestamp form is read, and a broken one is not", () => {
    expect(discordTime("2021-08-22T20:11:16.219+00:00")).toBe("2021-08-22T20:11:16.219Z");
    expect(discordTime("2021-08-22T20:11:16Z")).toBe("2021-08-22T20:11:16Z");
    expect(discordTime("2021-08-22T22:11:16+02:00")).toBe("2021-08-22T20:11:16Z");
    expect(discordTime("yesterday")).toBe("");
    expect(discordTime(1234)).toBe("");
  });

  test("what is not an export is refused, and says why", () => {
    const notJson = parseDiscordExport("{ nope");
    expect(notJson.doctor.ok).toBe(false);
    expect(notJson.doctor.errors[0]).toContain("not JSON");
    const noMessages = parseDiscordExport(JSON.stringify({ channel: { name: "general" } }));
    expect(noMessages.doctor.errors[0]).toContain("no messages list");
    const empty = parseDiscordExport(discord("general", []));
    expect(empty.doctor.ok).toBe(false);
    expect(empty.doctor.errors[0]).toContain("no messages");
    const unusable = parseDiscordExport(discord("general", [{ id: "", timestamp: "x" }, null]));
    expect(unusable.doctor.ok).toBe(false);
    const array = parseDiscordExport("[]");
    expect(array.doctor.ok).toBe(false);
    // A byte-order mark in front of the JSON changes nothing.
    expect(parseDiscordExport("\uFEFF" + discord("general", [{ id: "1", timestamp: "2021-08-22T20:11:16Z", author: { name: "ada" }, content: "hi" }])).doctor.ok).toBe(true);
  });
});

describe("the rows Ergo would have written", () => {
  test("a reply keeps the tag, a broken line does not become a row", () => {
    const { messages } = parseDiscordExport(exportFile);
    const written = discordRows(messages, () => false);
    expect(written.map((row) => row.msgid)).toEqual(["9001", "9002", "9003", "9004"]);
    const reply = JSON.parse(written[1]!.data);
    expect(reply.Tags).toEqual({ "+reply": "9001" });
    expect(reply.Message.Msgid).toBe("9002");
    expect(reply.Message.Time).toBe("2021-08-22T20:11:20Z");
    expect(reply.Nick).toBe("ben!~u@imported.invalid");
    expect(reply.AccountName).toBe("*");
    // A message with newlines is one multiline row, which is how Ergo stores one.
    const multiline = JSON.parse(written[3]!.data);
    expect(multiline.Message.Message).toBe("");
    expect(multiline.Message.Split.map((part: { Message: string }) => part.Message)).toEqual(["one", "```ts", "const x = 1;", "```"]);
  });

  test("two messages in one second do not share a nanotime", () => {
    const same = discord("general", [
      { id: "1", timestamp: "2021-08-22T20:11:16Z", author: { name: "ada" }, content: "a" },
      { id: "2", timestamp: "2021-08-22T20:11:16Z", author: { name: "ben" }, content: "b" },
    ]);
    const taken = new Set<bigint>();
    const written = discordRows(parseDiscordExport(same).messages, (nanotime) => taken.has(nanotime) || (taken.add(nanotime), false));
    expect(written.length).toBe(2);
    expect(written[1]!.nanotime - written[0]!.nanotime).toBe(1n);
  });

  test("a whole second comes before a fraction of it, in either input order", () => {
    const at = (id: string, timestamp: string) => ({ id, timestamp, author: { name: "ada" }, content: id });
    const forward = parseDiscordExport(discord("general", [at("1", "2021-08-22T10:01:00Z"), at("2", "2021-08-22T10:01:00.250Z")]));
    const reversed = parseDiscordExport(discord("general", [at("2", "2021-08-22T10:01:00.250Z"), at("1", "2021-08-22T10:01:00Z")]));
    expect(forward.messages.map((message) => message.id)).toEqual(["1", "2"]);
    expect(reversed.messages.map((message) => message.id)).toEqual(["1", "2"]);
  });
});

describe("the admin route", () => {
  test("a dry run reports and changes nothing", async () => {
    const refused = await app.request("/api/admin/discord-import/doctor", { method: "POST", headers: { ...adminHeaders, "X-Slirc-Admin": "" }, body: exportFile });
    expect(refused.status).toBe(403);
    const response = await app.request("/api/admin/discord-import/doctor", { method: "POST", headers: adminHeaders, body: exportFile });
    expect(response.status).toBe(200);
    const body = await response.json() as any;
    expect(body.doctor.messages).toBe(4);
    expect(body.staged).toBeUndefined();
    expect(readStaged()).toEqual([]);
  });

  test("committing needs the channel here, and stages the import", async () => {
    const missing = await app.request("/api/admin/discord-import", { method: "POST", headers: adminHeaders, body: exportFile });
    expect(missing.status).toBe(409);
    db.query("INSERT OR IGNORE INTO channels (channel, owner, visibility, created_at) VALUES ('#general', 'bitbonsai', 'workspace', 1)").run();
    const stagedResponse = await app.request("/api/admin/discord-import", { method: "POST", headers: adminHeaders, body: exportFile });
    expect(stagedResponse.status).toBe(200);
    const body = await stagedResponse.json() as any;
    expect(body.channel).toBe("#general");
    expect(body.next).toContain("import-discord.ts drain");
    const stagedImports = readStaged();
    expect(stagedImports.length).toBe(1);
    expect(stagedImports[0]!.channel).toBe("#general");
    expect(stagedImports[0]!.messages.length).toBe(4);
    const bad = await app.request("/api/admin/discord-import", { method: "POST", headers: adminHeaders, body: "{ nope" });
    expect(bad.status).toBe(400);
  });
});

describe("the history step", () => {
  test("writes the rows, keeps the reply tag, and a second run adds nothing", async () => {
    const historyDb = ergoDb();
    const sources = [{ file: "x", channel: "#general", messages: parseDiscordExport(exportFile).messages }];
    expect(() => applyDiscord({ historyDb, ergoStopped: false, sources })).toThrow("only while Ergo is stopped");
    const [first] = applyDiscord({ historyDb, ergoStopped: true, sources });
    expect(first).toEqual({ channel: "#general", written: 4, present: 0 });
    const written = rows(historyDb, "#general");
    expect(written.map((row) => row.msgid)).toEqual(["9001", "9002", "9003", "9004"]);
    expect(written[1]!.item.Tags).toEqual({ "+reply": "9001" });
    expect(written[1]!.item.Message.Time).toBe("2021-08-22T20:11:20Z");
    expect(written[3]!.item.Message.Split.length).toBe(4);
    const [again] = applyDiscord({ historyDb, ergoStopped: true, sources });
    expect(again).toEqual({ channel: "#general", written: 0, present: 4 });
    expect(rows(historyDb, "#general").length).toBe(4);
  });

  test("two messages of one instant get their own nanotimes, and a second run adds nothing", () => {
    const historyDb = ergoDb();
    const same = discord("general", [
      { id: "1", timestamp: "2021-08-22T20:11:16Z", author: { name: "ada" }, content: "a" },
      { id: "2", timestamp: "2021-08-22T20:11:16Z", author: { name: "ben" }, content: "b" },
    ]);
    const sources = [{ file: "x", channel: "#general", messages: parseDiscordExport(same).messages }];
    expect(applyDiscord({ historyDb, ergoStopped: true, sources })[0]).toEqual({ channel: "#general", written: 2, present: 0 });
    const written = rows(historyDb, "#general");
    expect(written.map((row) => row.msgid)).toEqual(["1", "2"]);
    expect(written[1]!.nanotime).not.toBe(written[0]!.nanotime);
    expect(BigInt(written[1]!.nanotime) - BigInt(written[0]!.nanotime)).toBe(1n);
    expect(applyDiscord({ historyDb, ergoStopped: true, sources })[0]).toEqual({ channel: "#general", written: 0, present: 2 });
    expect(rows(historyDb, "#general").length).toBe(2);
  });

  test("a staged import is checked again on the way in", async () => {
    await stageDiscord("#general", parseDiscordExport(exportFile).messages);
    expect(readStaged().length).toBe(1);
    expect(readStaged()[0]!.file.startsWith(stagedDir())).toBe(true);
    writeFileSync(join(stagedDir(), "zz.json"), JSON.stringify({ format: "something-else", version: 1 }));
    expect(() => readStaged()).toThrow("not a staged Slirc Discord import");
  });
});

describe("the queue", () => {
  // The queue's file order is random, so these carry distinct times: history order is time order.
  const small = (id: string, text: string, minute: number) => parseDiscordExport(discord("general", [
    { id, timestamp: `2021-08-22T20:1${minute}:16Z`, author: { name: "ada" }, content: text },
  ])).messages;

  test("a drain writes one file at a time and moves each to done/", async () => {
    const historyDb = ergoDb();
    await stageDiscord("#general", small("1", "first", 1));
    await stageDiscord("#general", small("2", "second", 2));
    expect(() => drainStaged({ historyDb, ergoStopped: false })).toThrow("only while Ergo is stopped");
    const report = drainStaged({ historyDb, ergoStopped: true });
    expect(report.applied.map((applied) => applied.written)).toEqual([1, 1]);
    expect(report.failed).toEqual([]);
    expect(report.remaining).toBe(0);
    expect(readdirSync(stagedDir())).toEqual([]);
    expect(readdirSync(doneDir()).length).toBe(2);
    expect(rows(historyDb, "#general").map((row) => row.msgid)).toEqual(["1", "2"]);
    // Nothing left to do, and staging the same messages again adds nothing.
    expect(drainStaged({ historyDb, ergoStopped: true }).applied).toEqual([]);
    await stageDiscord("#general", small("1", "first", 1));
    expect(drainStaged({ historyDb, ergoStopped: true }).applied).toEqual([{ channel: "#general", written: 0, present: 1 }]);
  });

  test("a file that cannot be read is kept in failed/ and does not hold up the queue", async () => {
    const historyDb = ergoDb();
    await stageDiscord("#general", small("1", "good", 1));
    writeFileSync(join(stagedDir(), "zz-broken.json"), "{ not json");
    const report = drainStaged({ historyDb, ergoStopped: true });
    expect(report.applied.length).toBe(1);
    expect(report.failed).toEqual([{ file: "zz-broken.json", error: "zz-broken.json is not readable JSON." }]);
    expect(readdirSync(failedDir())).toEqual(["zz-broken.json"]);
    expect(readdirSync(stagedDir())).toEqual([]);
    expect(rows(historyDb, "#general").length).toBe(1);
  });

  test("an import staged during a drain joins the same run", async () => {
    const historyDb = ergoDb();
    await stageDiscord("#general", small("1", "before", 1));
    let added = false;
    const report = drainStaged({
      historyDb, ergoStopped: true,
      afterPass: () => {
        if (added) return;
        added = true;
        writeFileSync(join(stagedDir(), "late.json"), JSON.stringify({
          format: "slirc-discord-import", version: 1, channel: "#general", savedAt: "2026-01-01T00:00:00Z",
          messages: [{ id: "2", time: "2021-08-22T20:11:20Z", nick: "ben", text: "during" }],
        }));
      },
    });
    expect(report.applied.map((applied) => applied.written)).toEqual([1, 1]);
    expect(readdirSync(doneDir()).length).toBe(2);
    expect(rows(historyDb, "#general").map((row) => row.msgid)).toEqual(["1", "2"]);
  });

  test("the staged directory defaults to the queue beside the app database", () => {
    expect(stagedDir()).toBe(join(staged, "staged"));
    expect(doneDir()).toBe(join(staged, "done"));
    expect(failedDir()).toBe(join(staged, "failed"));
  });
});
