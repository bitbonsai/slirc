import "./fixture.ts";

import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { inflateRawSync } from "node:zlib";
import { beforeEach, expect, mock, test } from "bun:test";

// Group export: Ergo is stubbed and history comes from a fake reader, so this proves the zip's
// layout, what is in scope and what never leaves, not CHATHISTORY paging against a real server.
const grants = await import("../src/grants.ts");
mock.module("../src/grants.ts", () => ({
  ...grants,
  createChannel: async () => {},
  setChannelTopic: async () => {},
  operClient: async () => { throw new Error("no Ergo in tests"); },
}));
const adminOps = await import("../src/admin-ops.ts");
mock.module("../src/admin-ops.ts", () => ({ ...adminOps, opAdmins: async () => {} }));

process.env.IRC_CHANNEL = "#lobby";
const { db } = await import("../src/db.ts");
const { app } = await import("../src/server.ts");
// GitHub is never asked from this file: the routes get a fetch that is always offline.
(await import("../src/routes/channel-groups.ts")).setGroupGithubFetch((async () => { throw new Error("offline"); }) as never);
const { buildGroupExport, exportLine, exportScope, readHistoryPages } = await import("../src/group-export.ts");
const { setGroupExportBuilder } = await import("../src/routes/channel-groups.ts");
const { parseLine } = await import("../src/irc.ts");

const ORIGIN = "https://app.example.test";
const sha = (value: string) => createHash("sha256").update(value).digest("hex");
db.query("INSERT OR IGNORE INTO accounts (nick, email, role, kind, verified_at, created_at) VALUES ('ada', 'ada@example.com', 'member', 'human', 1, 1)").run();
db.query("INSERT OR IGNORE INTO sessions (token_hash, nick, created_at) VALUES (?, 'bitbonsai', ?)").run(sha("admin-session"), Date.now());
db.query("INSERT OR IGNORE INTO sessions (token_hash, nick, created_at) VALUES (?, 'ada', ?)").run(sha("member-session"), Date.now());
const adminHeaders = { Cookie: "slirc_session=admin-session", Origin: ORIGIN, "Content-Type": "application/json", "X-Slirc-Admin": "1" };

// Reads a zip the way unzip does: from the central directory at the end.
function unzip(data: Uint8Array): Map<string, Uint8Array> {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const end = data.length - 22;
  expect(view.getUint32(end, true)).toBe(0x06054b50);
  const files = new Map<string, Uint8Array>();
  let at = view.getUint32(end + 16, true);
  for (let i = 0; i < view.getUint16(end + 10, true); i++) {
    expect(view.getUint32(at, true)).toBe(0x02014b50);
    const method = view.getUint16(at + 10, true), crc = view.getUint32(at + 16, true), packed = view.getUint32(at + 20, true), size = view.getUint32(at + 24, true);
    const nameLength = view.getUint16(at + 28, true), local = view.getUint32(at + 42, true);
    const name = new TextDecoder().decode(data.subarray(at + 46, at + 46 + nameLength));
    const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    const raw = data.subarray(start, start + packed);
    const content = method === 8 ? new Uint8Array(inflateRawSync(raw)) : raw;
    expect(content.length).toBe(size);
    expect(Bun.hash.crc32(content)).toBe(crc);
    files.set(name, content);
    at += 46 + nameLength;
  }
  return files;
}
const text = (files: Map<string, Uint8Array>, name: string) => new TextDecoder().decode(files.get(name)!);
const lines = (files: Map<string, Uint8Array>, name: string) => text(files, name).split("\n").filter(Boolean).map((line) => JSON.parse(line));

const line = (raw: string) => parseLine(raw);
// History as Ergo sends it: newest page first, oldest row first inside a page.
const history: Record<string, string[][]> = {
  "#halloy-general": [
    [
      "@msgid=m3;time=2026-11-02T10:00:00.000Z;account=ada :ada!u@198.51.100.7 BATCH +b1 draft/multiline #halloy-general",
      "@batch=b1;msgid=m3;time=2026-11-02T10:00:00.000Z;account=ada;+slirc/cid=c3 :ada!u@198.51.100.7 PRIVMSG #halloy-general :first line",
      "@batch=b1;time=2026-11-02T10:00:00.000Z;account=ada :ada!u@198.51.100.7 PRIVMSG #halloy-general :second line",
      "@msgid=m4;time=2026-11-02T10:01:00.000Z;account=bob;+draft/reply=m3;+draft/react=👍 :bob!u@host TAGMSG #halloy-general",
      "@msgid=m5;time=2026-11-02T10:02:00.000Z;account=ada;+draft/edit=m1 :ada!u@host PRIVMSG #halloy-general :hello, edited",
      "@msgid=m6;time=2026-11-02T10:03:00.000Z;account=poll;+slirc/poll=7 :poll!u@host PRIVMSG #halloy-general :Lunch?",
    ],
    [
      "@msgid=j1;time=2026-11-01T09:00:00.000Z;account=ada :ada!u@198.51.100.7 JOIN #halloy-general",
      "@msgid=m1;time=2026-11-01T09:01:00.000Z;account=ada;+slirc/cid=c1 :ada!u@198.51.100.7 PRIVMSG #halloy-general :hello",
      "@msgid=m2;time=2026-11-01T09:02:00.000Z :HistServ!h@host PRIVMSG #halloy-general :ada joined",
    ],
  ],
  "#t-pub": [["@msgid=t1;time=2026-11-03T09:00:00.000Z;account=bob;+draft/reply=m1 :bob!u@host PRIVMSG #t-pub :in the thread"]],
};
const asked: string[] = [];
const read = (channel: string) => (async function* () { asked.push(channel); for (const page of history[channel] ?? []) yield page.map(line); })();
const build = () => buildGroupExport("halloy", { host: "chat.example.test", read, now: () => Date.parse("2026-11-29T12:00:00.000Z") });

beforeEach(async () => {
  asked.length = 0;
  db.exec("DELETE FROM channel_group_members; DELETE FROM channel_groups; DELETE FROM channels; DELETE FROM channel_members; DELETE FROM threads; DELETE FROM uploads; DELETE FROM reply_threads; DELETE FROM reply_thread_msgs");
  const made = await app.request("/api/admin/groups", { method: "POST", headers: adminHeaders, body: JSON.stringify({ slug: "halloy", name: "Halloy", description: "An IRC client", repo: "squidowl/halloy" }) });
  expect(made.status).toBe(201);
  const channel = db.query("INSERT INTO channels (channel, owner, visibility, created_at) VALUES (?, 'ada', ?, 1)");
  channel.run("#halloy-private", "secret"); channel.run("#dm-ada-bob", "direct"); channel.run("#other", "workspace");
  channel.run("#t-pub", "workspace"); channel.run("#t-priv", "secret");
  const thread = db.query("INSERT INTO threads (channel, parent, root, title, url, root_nick, root_text, root_time, created_by, created_at, last_activity) VALUES (?, ?, ?, ?, '', 'ada', 'hello', '2026-11-01T09:01:00.000Z', 'ada', 5, 5)");
  thread.run("#t-pub", "#halloy-general", "m1", "Public thread"); thread.run("#t-priv", "#halloy-general", "m1", "Private thread"); thread.run("#t-other", "#other", "x1", "Elsewhere");
  const upload = db.query("INSERT INTO uploads (id, nick, channel, kind, mime, data, created_at, width, height) VALUES (?, 'ada', ?, 'image', 'image/png', ?, ?, 2, 3)");
  upload.run("upGeneral", "#halloy-general", new Uint8Array([1, 2, 3, 4]), 10); upload.run("upThread", "#t-pub", new Uint8Array([5, 6]), 11);
  upload.run("upPrivate", "#halloy-private", new Uint8Array([9]), 12); upload.run("upDm", "#dm-ada-bob", new Uint8Array([9]), 13); upload.run("upPrivThread", "#t-priv", new Uint8Array([9]), 14);
  const root = db.query("INSERT INTO reply_threads (root_msgid, channel, root_author) VALUES (?, ?, 'ada')");
  root.run("m1", "#halloy-general"); root.run("d1", "#dm-ada-bob");
  const reply = db.query("INSERT INTO reply_thread_msgs (msgid, root_msgid, nick, at) VALUES (?, ?, 'bob', ?)");
  reply.run("m7", "m1", 20); reply.run("d2", "d1", 21);
});

test("scope is the group's public channels and their public threads", () => {
  // A private channel that carries the group's prefix is still not in the group, and a group
  // channel that went private drops out.
  expect(exportScope("halloy").channels).toEqual(["#halloy-general", "#halloy-feedback", "#halloy-issues", "#halloy-prs", "#halloy-discussions"]);
  expect(exportScope("halloy").threads.map((thread) => thread.channel)).toEqual(["#t-pub"]);
  db.query("UPDATE channels SET visibility = 'secret' WHERE channel = '#halloy-issues'").run();
  expect(exportScope("halloy").channels).not.toContain("#halloy-issues");
  expect(exportScope("nope")).toEqual({ channels: [], threads: [] });
});

test("a line keeps msgid, time, account, nick, command, text and every tag, and never a host", () => {
  expect(exportLine(line("@msgid=m1;time=2026-11-01T09:01:00.000Z;account=ada;+slirc/cid=c1 :ada!u@198.51.100.7 PRIVMSG #halloy-general :hello")))
    .toEqual({ msgid: "m1", time: "2026-11-01T09:01:00.000Z", account: "ada", nick: "ada", command: "PRIVMSG", text: "hello", tags: { msgid: "m1", time: "2026-11-01T09:01:00.000Z", account: "ada", "+slirc/cid": "c1" } });
  for (const raw of [":ada!u@h JOIN #x", ":ada!u@h MODE #x +b *!*@198.51.100.7", ":HistServ!h@h PRIVMSG #x :ada joined", "@batch=z :ada!u@h BATCH +z chathistory #x"]) expect(exportLine(line(raw))).toBeNull();
});

test("the zip holds the manifest, one file per channel and thread, uploads and reply threads", async () => {
  const built = await build();
  try {
    expect(built.filename).toBe("halloy-export-2026-11-29.zip");
    const data = await Bun.file(built.path).bytes();
    const files = unzip(data);
    expect([...files.keys()].sort()).toEqual([
      "channels/halloy-discussions.jsonl", "channels/halloy-feedback.jsonl", "channels/halloy-general.jsonl", "channels/halloy-issues.jsonl", "channels/halloy-prs.jsonl",
      "manifest.json", "reply-threads/messages.jsonl", "reply-threads/roots.jsonl", "threads/t-pub.jsonl", "uploads/index.jsonl", "uploads/upGeneral", "uploads/upThread",
    ]);
    // Only the group's own channels and its public thread were ever read.
    expect(asked.sort()).toEqual(["#halloy-discussions", "#halloy-feedback", "#halloy-general", "#halloy-issues", "#halloy-prs", "#t-pub"]);

    const manifest = JSON.parse(text(files, "manifest.json"));
    expect(manifest).toEqual(built.manifest as any);
    expect(manifest).toMatchObject({
      format: "slirc-group-export", version: 1, source: { host: "chat.example.test" }, exportedAt: "2026-11-29T12:00:00.000Z",
      group: { slug: "halloy", name: "Halloy", description: "An IRC client", repo: "squidowl/halloy", status: "active" },
      uploads: { file: "uploads/index.jsonl", count: 2, bytes: 6 }, replyThreads: { roots: 1, messages: 1 }, skippedEvents: 2,
    });
    expect(Object.keys(manifest.group).sort()).toEqual(["createdAt", "description", "iconUrl", "name", "readmeIntro", "repo", "slug", "sortOrder", "status", "website"]);
    expect(manifest.group.readmeIntro).toBe("");
    expect(manifest.channels).toHaveLength(5);
    expect(manifest.channels[0]).toEqual({
      channel: "#halloy-general", name: "general", heading: "General chat about squidowl/halloy.", link: "https://github.com/squidowl/halloy",
      topic: "General chat about squidowl/halloy. https://github.com/squidowl/halloy", file: "channels/halloy-general.jsonl", messages: 7,
    });
    expect(manifest.channels[2]).toMatchObject({ channel: "#halloy-issues", link: "https://github.com/squidowl/halloy/issues", messages: 0 });
    expect(manifest.threads).toEqual([{ channel: "#t-pub", parent: "#halloy-general", root: "m1", title: "Public thread", rootNick: "ada", rootText: "hello", rootTime: "2026-11-01T09:01:00.000Z", createdAt: 5, file: "threads/t-pub.jsonl", messages: 1 }]);

    // Oldest first across pages; the multi-line batch keeps its opener and its lines in order.
    const general = lines(files, "channels/halloy-general.jsonl");
    expect(general.map((row) => [row.command, row.msgid, row.text])).toEqual([
      ["PRIVMSG", "m1", "hello"], ["BATCH", "m3", ""], ["PRIVMSG", "m3", "first line"], ["PRIVMSG", "", "second line"],
      ["TAGMSG", "m4", ""], ["PRIVMSG", "m5", "hello, edited"], ["PRIVMSG", "m6", "Lunch?"],
    ]);
    expect(general[1]).toMatchObject({ batch: "b1", nick: "ada", account: "ada" });
    expect(general[2].tags).toEqual({ batch: "b1", msgid: "m3", time: "2026-11-02T10:00:00.000Z", account: "ada", "+slirc/cid": "c3" });
    expect(general[4].tags).toMatchObject({ "+draft/reply": "m3", "+draft/react": "👍" });
    expect(general[5].tags["+draft/edit"]).toBe("m1");
    expect(general[6].tags["+slirc/poll"]).toBe("7");
    expect(text(files, "channels/halloy-issues.jsonl")).toBe("");
    expect(lines(files, "threads/t-pub.jsonl")).toMatchObject([{ msgid: "t1", nick: "bob", text: "in the thread" }]);

    expect(lines(files, "uploads/index.jsonl")).toEqual([
      { id: "upGeneral", file: "uploads/upGeneral", mime: "image/png", kind: "image", channel: "#halloy-general", nick: "ada", createdAt: 10, width: 2, height: 3, bytes: 4 },
      { id: "upThread", file: "uploads/upThread", mime: "image/png", kind: "image", channel: "#t-pub", nick: "ada", createdAt: 11, width: 2, height: 3, bytes: 2 },
    ]);
    expect([...files.get("uploads/upGeneral")!]).toEqual([1, 2, 3, 4]);
    expect(lines(files, "reply-threads/roots.jsonl")).toEqual([{ rootMsgid: "m1", channel: "#halloy-general", rootAuthor: "ada" }]);
    expect(lines(files, "reply-threads/messages.jsonl")).toEqual([{ msgid: "m7", rootMsgid: "m1", nick: "bob", at: 20 }]);

    // Nothing private anywhere in the archive: no DM, private channel, private thread, address or host.
    const everything = new TextDecoder("latin1").decode(Buffer.concat([...files.values()]));
    for (const secret of ["dm-ada-bob", "halloy-private", "t-priv", "upDm", "upPrivate", "upPrivThread", "d1", "ada@example.com", "owner@example.com", "198.51.100.7", "created_by", "webhook"]) {
      expect(everything).not.toContain(secret);
    }
  } finally { await built.cleanup(); }
  expect(existsSync(built.path)).toBe(false);
});

test("a channel that cannot be read in full fails the whole export and leaves no file", async () => {
  const broken = (channel: string) => (async function* () { if (channel === "#halloy-prs") throw new Error("Reading #halloy-prs timed out."); yield* read(channel); })();
  await expect(buildGroupExport("halloy", { host: "chat.example.test", read: broken })).rejects.toThrow("Reading #halloy-prs timed out.");
  await expect(buildGroupExport("nope", { host: "chat.example.test", read })).rejects.toThrow("project not found");
});

test("only an admin downloads it, and never from another site", async () => {
  setGroupExportBuilder((slug, options) => buildGroupExport(slug, { ...options, read }));
  try {
    expect((await app.request("/api/admin/groups/halloy/export")).status).toBe(401);
    expect((await app.request("/api/admin/groups/halloy/export", { headers: { Cookie: "slirc_session=member-session" } })).status).toBe(403);
    expect((await app.request("/api/admin/groups/halloy/export", { headers: { Cookie: "slirc_session=admin-session", "Sec-Fetch-Site": "cross-site" } })).status).toBe(403);
    expect((await app.request("/api/admin/groups/nope/export", { headers: { Cookie: "slirc_session=admin-session" } })).status).toBe(404);
    expect(asked).toEqual([]);

    const response = await app.request("/api/admin/groups/halloy/export", { headers: { Cookie: "slirc_session=admin-session", "Sec-Fetch-Site": "same-origin" } });
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe("application/zip");
    expect(response.headers.get("Content-Disposition")).toMatch(/^attachment; filename="halloy-export-\d{4}-\d\d-\d\d\.zip"$/);
    const files = unzip(new Uint8Array(await response.arrayBuffer()));
    expect(JSON.parse(text(files, "manifest.json")).source.host).toBe("app.example.test");
    expect(files.has("channels/halloy-general.jsonl")).toBe(true);
  } finally { setGroupExportBuilder(null); }
});

// A stand-in for the oper connection: SAJOIN echoes a JOIN, and CHATHISTORY BEFORE answers like
// Ergo, with the newest rows strictly older than the bound, oldest first, inside one batch.
function fakeIrc(rows: { time: string; raw: string[] }[]) {
  const waiting = new Set<(message: any) => boolean>();
  const requests: string[] = [];
  const emit = (raw: string) => { const message = parseLine(raw); for (const check of [...waiting]) if (check(message)) waiting.delete(check); };
  let batches = 0;
  const client = {
    nick: "reader",
    waitFor(check: (message: any) => boolean) { return new Promise<void>((resolve) => { waiting.add((message) => { if (!check(message)) return false; resolve(); return true; }); }); },
    send(command: string) {
      const [verb, ...rest] = command.split(" ");
      queueMicrotask(() => {
        if (verb === "SAJOIN") emit(`:reader!o@h JOIN ${rest[1]}`);
        if (verb !== "CHATHISTORY") return;
        requests.push(rest[2]!);
        const [, channel, bound, limit] = rest;
        const older = bound === "*" ? rows : rows.filter((row) => row.time < bound!.replace("timestamp=", ""));
        const ref = `h${++batches}`;
        emit(`:irc BATCH +${ref} chathistory ${channel}`);
        for (const row of older.slice(-Number(limit))) for (const raw of row.raw) emit(raw.replace("@", `@batch=${raw.includes("batch=") ? "" : ref};`).replace("batch=;", ""));
        emit(`:irc BATCH -${ref}`);
      });
      return true;
    },
  };
  return { client: client as any, requests };
}
const said = (id: string, time: string, textOf = id) => ({ time, raw: [`@msgid=${id};time=${time};account=ada :ada!u@h PRIVMSG #halloy-general :${textOf}`] });

test("three messages in one millisecond across a page edge are each exported once", async () => {
  const T = "2026-11-02T10:00:00.123Z";
  const { client, requests } = fakeIrc([
    said("a", "2026-11-02T09:00:00.000Z"), said("b", T), said("c", T), said("d", T), said("e", "2026-11-02T11:00:00.000Z"), said("f", "2026-11-02T11:01:00.000Z"),
  ]);
  const pages: string[][] = [];
  for await (const page of readHistoryPages(client, "#halloy-general", 4, 500)) pages.push(page.map((item) => item.tags.msgid!));
  // Page one ends inside the run: it holds c and d but not b. An exclusive cursor at T would
  // skip b; asking from T + 1 ms returns c and d again, and they are dropped as already written.
  expect(pages).toEqual([["c", "d", "e", "f"], ["a", "b"]]);
  expect(requests).toEqual(["*", "timestamp=2026-11-02T10:00:00.124Z", "timestamp=2026-11-02T09:00:00.001Z"]);
});

test("a multi-line message at the edge stays whole and is not repeated", async () => {
  const T = "2026-11-02T10:00:00.123Z";
  const multi = { time: T, raw: [
    `@msgid=m;time=${T};account=ada :ada!u@h BATCH +x draft/multiline #halloy-general`,
    `@batch=x;msgid=m;time=${T} :ada!u@h PRIVMSG #halloy-general :one`,
    `@batch=x;time=${T} :ada!u@h PRIVMSG #halloy-general :two`,
  ] };
  const { client } = fakeIrc([said("a", "2026-11-02T09:00:00.000Z"), said("b", T), multi, said("e", "2026-11-02T11:00:00.000Z")]);
  const seen: string[] = [];
  for await (const page of readHistoryPages(client, "#halloy-general", 4, 500)) for (const item of page) seen.push(`${item.command}:${item.params.at(-1)}`);
  expect(seen.filter((entry) => entry.startsWith("PRIVMSG")).sort()).toEqual(["PRIVMSG:a", "PRIVMSG:b", "PRIVMSG:e", "PRIVMSG:one", "PRIVMSG:two"]);
  expect(seen.filter((entry) => entry.startsWith("BATCH"))).toHaveLength(1);
});

test("more same-instant messages than a page holds stops the export instead of cutting it", async () => {
  const T = "2026-11-02T10:00:00.123Z";
  const { client } = fakeIrc([said("a", "2026-11-02T09:00:00.000Z"), said("b", T), said("c", T), said("d", T)]);
  const read = async () => { for await (const _page of readHistoryPages(client, "#halloy-general", 2, 500)) { /* drain */ } };
  await expect(read()).rejects.toThrow("too many messages share one timestamp");
});
