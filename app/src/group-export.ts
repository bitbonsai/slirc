// Group export ("takeout"): one zip with a channel group's channels, their threads, the history of
// each, the uploads those channels hold, and the group's metadata. An admin builds it from Admin >
// Groups; there is no import here yet. FORMAT below is the contract an importer is written against.
//
// FORMAT (version 1)
//
//   manifest.json               Written last. { format: "slirc-group-export", version: 1,
//                               source: { host }, exportedAt (ISO 8601),
//                               group: { slug, name, description, repo, iconUrl, readmeIntro, website, status, sortOrder, createdAt },
//                               A group has one text, `description`. `readmeIntro` is always "" now; exports made
//                               before the two were joined can carry text there, and an importer uses it when
//                               `description` is empty. `website` is absent from those older exports.
//                               channels: [{ channel, name, heading, link, topic, file, messages }],
//                               threads:  [{ channel, parent, root, title, rootNick, rootText, rootTime, createdAt, file, messages }],
//                               uploads: { file, count, bytes }, replyThreads: { roots, messages },
//                               skippedEvents }
//                               `channel` is the full IRC name (#halloy-general); `name` is it without
//                               the "<slug>-" prefix, which is what a self-hosted import keeps.
//                               A thread's `parent` is one of `channels`; `root` is the msgid it hangs from.
//   channels/<name>.jsonl       One line per history row of that channel, oldest first.
//   threads/<name>.jsonl        The same for each thread channel. <name> is the channel without "#".
//                               Line: { msgid, time, account, nick, command, text, tags }
//                                 command  PRIVMSG, NOTICE, TAGMSG, or BATCH (a draft/multiline opener).
//                                 text     the message text; "" for TAGMSG and BATCH. A CTCP ACTION keeps its \x01 framing.
//                                 tags     every IRCv3 tag as received, unescaped: msgid, time, account, batch,
//                                          +slirc/cid, +draft/reply, +draft/edit, +draft/react, +draft/unreact,
//                                          +slirc/poll, +slirc/poll-tally, draft/multiline-concat, and any other.
//                                 tags.batch on a stand-alone line is only the history page it arrived in; ignore it.
//                                 A multi-line message is its BATCH line ({ batch: "<ref>" } beside the fields above) followed
//                                 by its PRIVMSG lines in order, each with tags.batch === "<ref>". An edit is a later line
//                                 whose tags["+draft/edit"] names the msgid it replaces. A reaction is a TAGMSG whose
//                                 +draft/reply names its target. Deleted messages are not in history, so not here.
//                               Joins, parts, mode and topic changes are left out and counted in skippedEvents.
//                               Hosts and IP addresses are never written: identity is nick and account only.
//   uploads/index.jsonl         One line per upload: { id, file, mime, kind, channel, nick, createdAt, width, height, bytes }
//   uploads/<id>                The file itself, as stored. Messages refer to it as /uploads/<id>.
//   reply-threads/roots.jsonl   reply_threads rows: { rootMsgid, channel, rootAuthor }
//   reply-threads/messages.jsonl  reply_thread_msgs rows: { msgid, rootMsgid, nick, at }
//
// Never exported: DMs, private channels and private threads, email addresses, account ids, IRC
// passwords, sessions, webhook or repository secrets.

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { db } from "./db.ts";
import { channelGroup } from "./channel-groups.ts";
import { operClient } from "./grants.ts";
import { joinHistoryChannel, pageHistoryResult } from "./history.ts";
import { type IrcClient, type ParsedMessage } from "./irc.ts";
import { ZipWriter } from "./zip-writer.ts";

export const EXPORT_FORMAT = "slirc-group-export";
export const EXPORT_VERSION = 1;
const PAGE_SIZE = 500;
const PAGE_TIMEOUT_MS = 20_000;
const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

// One channel's history as pages, newest page first, rows oldest first inside a page.
export type HistoryReader = (channel: string) => AsyncIterable<ParsedMessage[]>;

type ThreadRow = { channel: string; parent: string; root: string; title: string; root_nick: string; root_text: string; root_time: string; created_at: number };

// The channels an export may read: the group's own, while each is still a public channel, and the
// thread channels under them that are public too. A private thread under a public channel stays out.
export function exportScope(slug: string): { channels: string[]; threads: ThreadRow[] } {
  const isPublic = (channel: string) => !!db.query("SELECT 1 FROM channels WHERE channel = ? AND visibility = 'workspace' AND is_group = 0").get(channel);
  const channels = (channelGroup(slug)?.channels ?? []).map((item) => item.channel).filter(isPublic);
  const threads = channels.flatMap((parent) =>
    (db.query("SELECT channel, parent, root, title, root_nick, root_text, root_time, created_at FROM threads WHERE parent = ? ORDER BY created_at, channel").all(parent) as ThreadRow[])
      .filter((thread) => isPublic(thread.channel)));
  return { channels, threads };
}

// One history row as an export line, or null for what the export leaves out.
export function exportLine(message: ParsedMessage): Record<string, unknown> | null {
  const multiline = message.command === "BATCH" && message.params[1] === "draft/multiline";
  if (!multiline && !["PRIVMSG", "NOTICE", "TAGMSG"].includes(message.command)) return null;
  const nick = message.prefix?.split("!")[0] || "";
  // HistServ lines are Ergo's own replay of events, not messages anyone sent.
  if (/^histserv$/i.test(nick)) return null;
  return {
    msgid: message.tags.msgid || "", time: message.tags.time || "", account: message.tags.account || "", nick,
    command: message.command,
    ...(multiline ? { batch: (message.params[0] || "").slice(1) } : {}),
    text: message.command === "PRIVMSG" || message.command === "NOTICE" ? message.params.at(-1) || "" : "",
    tags: message.tags,
  };
}

// A page split into what must stay together: a multi-line message is its BATCH line and its
// lines, everything else stands alone. The key says whether a later page already delivered it.
type Unit = { key: string; time: string; items: ParsedMessage[] };

function pageUnits(items: ParsedMessage[]): Unit[] {
  const units: Unit[] = [];
  const open = new Map<string, Unit>();
  for (const item of items) {
    if (item.command === "BATCH" && item.params[1] === "draft/multiline") {
      const unit: Unit = { key: item.tags.msgid || "", time: item.tags.time || "", items: [item] };
      open.set((item.params[0] || "").slice(1), unit);
      units.push(unit);
      continue;
    }
    const batch = item.tags.batch ? open.get(item.tags.batch) : undefined;
    if (batch) {
      batch.items.push(item);
      batch.key ||= item.tags.msgid || "";
      batch.time ||= item.tags.time || "";
      continue;
    }
    // A row without a msgid is told apart by everything it carries.
    units.push({ key: item.tags.msgid || JSON.stringify([item.command, item.prefix, item.params, item.tags.time]), time: item.tags.time || "", items: [item] });
  }
  for (const unit of units) unit.key ||= JSON.stringify(unit.items.map((item) => [item.prefix, item.params.at(-1), item.tags.time]));
  return units;
}

// One channel's history, newest page first, without a gap or a repeat at a page edge. CHATHISTORY
// BEFORE a timestamp leaves out that instant, so messages sharing the millisecond of a page's
// oldest row would be lost. Each next request therefore asks from one millisecond later, which
// returns that instant again, and what the previous page already delivered is dropped by msgid.
export async function* readHistoryPages(client: IrcClient, channel: string, pageSize = PAGE_SIZE, timeoutMs = PAGE_TIMEOUT_MS): AsyncGenerator<ParsedMessage[]> {
  if (!await joinHistoryChannel(client, channel)) throw new Error(`Could not read ${channel}.`);
  try {
    let before = "*";
    let edge = "";
    let seen = new Set<string>();
    for (;;) {
      // A slow or refused page stops the export: a short file must never pass for a whole one.
      const page = await pageHistoryResult(client, channel, before, pageSize, timeoutMs, true);
      if (!page.complete) throw new Error(`Reading ${channel} timed out.`);
      const units = pageUnits(page.items);
      const fresh = units.filter((unit) => !(unit.time === edge && seen.has(unit.key)));
      if (fresh.length) yield fresh.flatMap((unit) => unit.items);
      if (page.items.length < pageSize) return;
      // A full page of nothing new means more messages share one instant than a page holds; a
      // timestamp cannot step through them, and stopping here would pass a cut file for a whole one.
      if (!fresh.length) throw new Error(`Reading ${channel} stopped: too many messages share one timestamp.`);
      const oldest = units.map((unit) => unit.time).filter(Boolean).sort()[0];
      const at = oldest ? Date.parse(oldest) : NaN;
      if (Number.isNaN(at)) throw new Error(`Reading ${channel} stopped: history has no usable timestamps.`);
      if (oldest !== edge) { edge = oldest!; seen = new Set(); }
      for (const unit of units) if (unit.time === edge) seen.add(unit.key);
      before = `timestamp=${new Date(at + 1).toISOString()}`;
    }
  } finally {
    client.send(`PART ${channel}`);
  }
}

async function writeChannel(zip: ZipWriter, path: string, pages: AsyncIterable<ParsedMessage[]>, dir: string, counts: { skipped: number }): Promise<number> {
  // History arrives newest page first. Pages wait on disk, then go into the zip oldest first.
  const spooled: string[] = [];
  let messages = 0;
  for await (const page of pages) {
    const lines: string[] = [];
    for (const item of page) {
      const line = exportLine(item);
      if (line) lines.push(JSON.stringify(line)); else counts.skipped += 1;
    }
    if (!lines.length) continue;
    messages += lines.length;
    const spool = join(dir, `page-${spooled.length}`);
    await Bun.write(spool, lines.join("\n") + "\n");
    spooled.push(spool);
  }
  zip.begin(path, true);
  for (const spool of spooled.reverse()) {
    await zip.write(await Bun.file(spool).bytes());
    await rm(spool, { force: true });
  }
  zip.end();
  return messages;
}

export type GroupExport = { path: string; filename: string; manifest: Record<string, unknown>; cleanup: () => Promise<void> };

// Builds the zip in a temporary directory and returns its path. The caller streams the file and
// then calls cleanup. Throws when the group is unknown or any channel could not be read in full.
export async function buildGroupExport(slug: string, options: { host: string; read?: HistoryReader; now?: () => number } ): Promise<GroupExport> {
  const group = channelGroup(slug);
  if (!group) throw new Error("project not found");
  const now = options.now ?? Date.now;
  const scope = exportScope(slug);
  const dir = await mkdtemp(join(tmpdir(), "slirc-group-export-"));
  const cleanup = () => rm(dir, { recursive: true, force: true });
  let client: IrcClient | null = null;
  try {
    let read = options.read;
    if (!read) {
      // event-playback keeps joins and mode changes as their own commands, so they can be left out
      // by command; multiline keeps a multi-line message as one batch.
      const oper = client = await operClient(["draft/chathistory", "batch", "message-tags", "server-time", "account-tag", "draft/event-playback", "draft/multiline"]);
      oper.send(`MODE ${oper.nick} +B`);
      read = (channel) => readHistoryPages(oper, channel);
    }
    const path = join(dir, "export.zip");
    const zip = new ZipWriter(Bun.file(path).writer());
    const counts = { skipped: 0 };
    const fileFor = (folder: string, channel: string) => {
      const name = channel.replace(/^#/, "");
      if (!SAFE_NAME.test(name)) throw new Error(`Channel ${channel} can't be exported.`);
      return `${folder}/${name}.jsonl`;
    };

    const channels = [];
    for (const channel of scope.channels) {
      const meta = group.channels.find((item) => item.channel === channel)!;
      const file = fileFor("channels", channel);
      const topic = (db.query("SELECT topic FROM channels WHERE channel = ?").get(channel) as { topic: string } | null)?.topic ?? "";
      channels.push({ channel, name: meta.name, heading: meta.heading, link: meta.link, topic, file, messages: await writeChannel(zip, file, read(channel), dir, counts) });
    }
    const threads = [];
    for (const thread of scope.threads) {
      const file = fileFor("threads", thread.channel);
      threads.push({
        channel: thread.channel, parent: thread.parent, root: thread.root, title: thread.title, rootNick: thread.root_nick, rootText: thread.root_text,
        rootTime: thread.root_time, createdAt: thread.created_at, file, messages: await writeChannel(zip, file, read(thread.channel), dir, counts),
      });
    }

    // Uploads are read one row at a time: the index first holds only ids, then each file is loaded alone.
    const all = [...scope.channels, ...scope.threads.map((thread) => thread.channel)];
    const marks = all.map(() => "?").join(", ");
    const uploadRows = all.length ? db.query(`SELECT id, nick, channel, kind, mime, created_at, width, height, length(data) AS bytes FROM uploads WHERE channel IN (${marks}) ORDER BY created_at, id`).all(...all) as
      { id: string; nick: string; channel: string; kind: string; mime: string; created_at: number; width: number | null; height: number | null; bytes: number }[] : [];
    const uploads = uploadRows.filter((row) => SAFE_NAME.test(row.id));
    await zip.file("uploads/index.jsonl", uploads.map((row) => JSON.stringify({
      id: row.id, file: `uploads/${row.id}`, mime: row.mime, kind: row.kind, channel: row.channel, nick: row.nick, createdAt: row.created_at, width: row.width, height: row.height, bytes: row.bytes,
    }) + "\n").join(""));
    for (const row of uploads) {
      const stored = db.query("SELECT data FROM uploads WHERE id = ?").get(row.id) as { data: Uint8Array } | null;
      if (stored) await zip.file(`uploads/${row.id}`, stored.data, false);
    }

    let roots = 0, replies = 0;
    zip.begin("reply-threads/roots.jsonl", true);
    for (const channel of all) {
      for (const row of db.query("SELECT root_msgid, channel, root_author FROM reply_threads WHERE channel = ? ORDER BY root_msgid").iterate(channel) as Iterable<{ root_msgid: string; channel: string; root_author: string }>) {
        await zip.write(JSON.stringify({ rootMsgid: row.root_msgid, channel: row.channel, rootAuthor: row.root_author }) + "\n");
        roots += 1;
      }
    }
    zip.end();
    zip.begin("reply-threads/messages.jsonl", true);
    for (const channel of all) {
      for (const row of db.query(`SELECT m.msgid, m.root_msgid, m.nick, m.at FROM reply_thread_msgs m JOIN reply_threads r ON r.root_msgid = m.root_msgid
        WHERE r.channel = ? ORDER BY m.root_msgid, m.at`).iterate(channel) as Iterable<{ msgid: string; root_msgid: string; nick: string; at: number }>) {
        await zip.write(JSON.stringify({ msgid: row.msgid, rootMsgid: row.root_msgid, nick: row.nick, at: row.at }) + "\n");
        replies += 1;
      }
    }
    zip.end();

    const row = db.query("SELECT created_at FROM channel_groups WHERE slug = ?").get(slug) as { created_at: number };
    const manifest = {
      format: EXPORT_FORMAT, version: EXPORT_VERSION, source: { host: options.host }, exportedAt: new Date(now()).toISOString(),
      group: { slug: group.slug, name: group.name, description: group.description, repo: group.repo, iconUrl: group.iconUrl, readmeIntro: "", website: group.website, status: group.status, sortOrder: group.sortOrder, createdAt: row.created_at },
      channels, threads,
      uploads: { file: "uploads/index.jsonl", count: uploads.length, bytes: uploads.reduce((sum, item) => sum + item.bytes, 0) },
      replyThreads: { roots, messages: replies },
      skippedEvents: counts.skipped,
    };
    await zip.file("manifest.json", JSON.stringify(manifest, null, 2) + "\n");
    await zip.finish();
    return { path, filename: `${group.slug}-export-${new Date(now()).toISOString().slice(0, 10)}.zip`, manifest, cleanup };
  } catch (error) {
    await cleanup();
    throw error;
  } finally {
    client?.quit();
  }
}
