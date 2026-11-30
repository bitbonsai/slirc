// The app half of a group import: with the instance running, make the export's channels and
// thread channels through the same helpers the app uses (so Ergo registers them), and load its
// uploads, thread rows and reply-thread rows into the app database. History itself is written
// separately, with Ergo stopped (group-import-history.ts). Accounts do not travel: nothing here
// creates one, and imported messages keep their old nicks as text.
//
// Safe to run again: channels that exist are kept, uploads already loaded are skipped, rows that
// exist are left alone. Everything is checked before the first change, so a refused import
// changes nothing.

import { createHash } from "node:crypto";
import { db } from "./db.ts";
import { accountByNick, ircChannelExists } from "./accounts.ts";
import { channelInfo, isOpenChannel } from "./rooms.ts";
import { createChannel, readPrivateChannelMode, setChannelTopic } from "./grants.ts";
import { addGroupChannel, channelGroup, createGroup, groupOfChannel, setGroupChannelHeading } from "./channel-groups.ts";
import { ZipReader, type ZipEntry } from "./zip-reader.ts";
import { MAX_JSONL_BYTES, MAX_UPLOAD_BYTES, MSGID, UPLOAD_ID, readPlan, type ImportPlan } from "./group-import-plan.ts";

const NICK = /^[^\s!@,*?#:\x00-\x1f\x7f]{1,64}$/;
const MIME: Record<string, RegExp> = { image: /^image\/[a-z0-9.+-]{1,40}$/, video: /^video\/[a-z0-9.+-]{1,40}$/ };

type UploadRow = { id: string; mime: string; kind: string; channel: string; nick: string; createdAt: number; width: number | null; height: number | null; entry: ZipEntry };
export type ImportReport = {
  channels: { channel: string; from: string; created: boolean }[];
  threads: { channel: string; parent: string; created: boolean }[];
  uploads: { added: number; present: number };
  replyThreads: { roots: number; messages: number };
  group: string | null;
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const sha = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");
const size = (value: unknown) => (Number.isSafeInteger(value) && (value as number) > 0 && (value as number) < 100_000 ? value as number : null);

async function readUploads(zip: ZipReader, plan: ImportPlan): Promise<UploadRow[]> {
  const index = zip.entry("uploads/index.jsonl");
  const rows: UploadRow[] = [];
  const seen = new Set<string>();
  if (!index) return rows;
  for await (const raw of zip.lines(index, MAX_JSONL_BYTES)) {
    let item: any;
    try { item = JSON.parse(raw); } catch { throw new Error("uploads/index.jsonl is not readable."); }
    const id = typeof item?.id === "string" && UPLOAD_ID.test(item.id) ? item.id as string : "";
    if (!id || seen.has(id) || item.file !== `uploads/${id}`) throw new Error(`The uploads list has an entry that is not valid: ${JSON.stringify(String(item?.id).slice(0, 80))}.`);
    seen.add(id);
    const channel = typeof item.channel === "string" ? plan.target(item.channel) : null;
    if (!channel) throw new Error(`Upload ${id} belongs to a channel that is not in the export.`);
    if (!MIME[item.kind]?.test(item.mime ?? "")) throw new Error(`Upload ${id} is not an image or a video.`);
    const entry = zip.entry(`uploads/${id}`);
    if (!entry) throw new Error(`Upload ${id} is listed, but its file is not in the zip.`);
    if (entry.size > MAX_UPLOAD_BYTES) throw new Error(`Upload ${id} is larger than the import allows.`);
    rows.push({
      id, mime: item.mime, kind: item.kind, channel, nick: typeof item.nick === "string" && NICK.test(item.nick) ? item.nick : "imported",
      createdAt: Number.isSafeInteger(item.createdAt) && item.createdAt > 0 ? item.createdAt : Date.now(), width: size(item.width), height: size(item.height), entry,
    });
  }
  return rows;
}

// A channel the import may write into: one it will create, or an existing public channel.
async function channelState(channel: string, thread: boolean): Promise<"create" | "exists"> {
  const info = channelInfo(channel);
  const isThread = !!db.query("SELECT 1 FROM threads WHERE channel = ?").get(channel);
  if (info) {
    if (info.visibility !== "workspace" || info.isGroup || isThread !== thread) throw new Error(`${channel} already exists here and is not a public channel. Rename it, or import with --keep-names. Nothing was imported.`);
    return "exists";
  }
  if (isOpenChannel(channel)) {
    if (thread) throw new Error(`${channel} already exists here. Nothing was imported.`);
    return "exists";
  }
  if (await ircChannelExists(channel)) throw new Error(`${channel} already exists on the IRC server but not in Slirc. Nothing was imported.`);
  return "create";
}

export async function importGroupChannels(zipPath: string, options: { owner: string; keepNames?: boolean; settleMs?: number }): Promise<ImportReport> {
  const owner = accountByNick(options.owner);
  if (!owner || owner.kind !== "human") throw new Error(`No account named ${options.owner} here. Pass --owner with the nick that should own the imported channels.`);
  const zip = await ZipReader.open(zipPath);
  try {
    const plan = await readPlan(zip, options);
    const uploads = await readUploads(zip, plan);

    // Everything that could refuse the import is decided before the first change.
    const channelStates = new Map<string, "create" | "exists">();
    for (const channel of plan.channels) channelStates.set(channel.target, await channelState(channel.target, false));
    for (const thread of plan.threads) channelStates.set(thread.channel, await channelState(thread.channel, true));
    if (plan.keepNames) {
      const existing = channelGroup(plan.group.slug);
      for (const channel of plan.channels) {
        const group = groupOfChannel(channel.target);
        if (group && group !== plan.group.slug) throw new Error(`${channel.target} is already in another project here. Nothing was imported.`);
      }
      if (existing && existing.channels.some((item) => !plan.channels.some((channel) => channel.target === item.channel))) {
        throw new Error(`A different project named ${plan.group.slug} already exists here. Nothing was imported.`);
      }
    }
    const present = new Set<string>();
    for (const upload of uploads) {
      const stored = db.query("SELECT channel, data FROM uploads WHERE id = ?").get(upload.id) as { channel: string; data: Uint8Array } | null;
      if (!stored) continue;
      // The same file under the same id is an earlier run of this import. Anything else is another
      // file's id, and old links must never start showing a different file.
      if (stored.channel !== upload.channel || sha(stored.data) !== sha(await zip.bytes(upload.entry, MAX_UPLOAD_BYTES))) {
        throw new Error(`Upload id ${upload.id} is already used by another file here. Nothing was imported.`);
      }
      present.add(upload.id);
    }

    const report: ImportReport = { channels: [], threads: [], uploads: { added: 0, present: present.size }, replyThreads: { roots: 0, messages: 0 }, group: null };
    // The oper connection opens with a burst of commands, and Ergo's flood protection then holds
    // its next replies back for a few seconds. Open it now and let that pass, so the first channel
    // is not refused for a slow answer. The first check of a channel changes nothing, so one more
    // try after a slow answer is safe.
    if ([...channelStates.values()].includes("create")) {
      await readPrivateChannelMode(plan.channels[0]!.target).catch(() => null);
      await sleep(options.settleMs ?? 4_000);
    }
    const provision = async (channel: string) => {
      if (channelStates.get(channel) !== "create") return false;
      try {
        await createChannel(channel, owner.nick, "workspace");
      } catch (error) {
        if (!/^WHO for .* got no reply$/.test(error instanceof Error ? error.message : "")) throw error;
        await sleep(options.settleMs ?? 4_000);
        await createChannel(channel, owner.nick, "workspace");
      }
      db.transaction(() => {
        db.query("INSERT INTO channels (channel, owner, visibility, created_at) VALUES (?, ?, 'workspace', ?)").run(channel, owner.nick, Date.now());
        db.query("INSERT INTO channel_members (channel, nick) VALUES (?, ?) ON CONFLICT DO NOTHING").run(channel, owner.nick);
      })();
      return true;
    };

    for (const channel of plan.channels) {
      const created = await provision(channel.target);
      // A channel that was here before keeps its own topic.
      if (created && channel.topic) {
        await setChannelTopic(channel.target, channel.topic).catch((error) => console.error(`topic for ${channel.target} was not set:`, error instanceof Error ? error.message : error));
        db.query("UPDATE channels SET topic = ? WHERE channel = ?").run(channel.topic, channel.target);
      }
      report.channels.push({ channel: channel.target, from: channel.source, created });
    }
    for (const thread of plan.threads) {
      const created = await provision(thread.channel);
      db.query(`INSERT INTO threads (channel, parent, root, title, url, root_nick, root_text, root_time, created_by, created_at, last_activity)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(channel) DO NOTHING`)
        .run(thread.channel, thread.parent, thread.root, thread.title, `/?room=${encodeURIComponent(thread.parent)}&msg=${encodeURIComponent(thread.root)}`,
          thread.rootNick, thread.rootText, thread.rootTime, owner.nick, thread.createdAt, thread.createdAt);
      report.threads.push({ channel: thread.channel, parent: thread.parent, created });
    }

    if (plan.keepNames) {
      // With its names kept, the group itself comes along, so the sidebar shows it as one.
      if (!channelGroup(plan.group.slug)) createGroup({ slug: plan.group.slug, name: plan.group.name, description: plan.group.description, repo: plan.group.repo, website: plan.group.website, createdBy: owner.id });
      for (const channel of plan.channels) {
        if (!groupOfChannel(channel.target)) {
          addGroupChannel(plan.group.slug, channel.target);
          setGroupChannelHeading(plan.group.slug, channel.target, channel.heading, channel.link);
        }
      }
      report.group = plan.group.slug;
    }

    // One file in memory at a time.
    const addUpload = db.query("INSERT INTO uploads (id, nick, channel, kind, mime, data, created_at, width, height) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)");
    for (const upload of uploads) {
      if (present.has(upload.id)) continue;
      addUpload.run(upload.id, upload.nick, upload.channel, upload.kind, upload.mime, await zip.bytes(upload.entry, MAX_UPLOAD_BYTES), upload.createdAt, upload.width, upload.height);
      report.uploads.added += 1;
    }

    const roots = zip.entry("reply-threads/roots.jsonl");
    const kept = new Set<string>();
    if (roots) {
      const add = db.query("INSERT INTO reply_threads (root_msgid, channel, root_author) VALUES (?, ?, ?) ON CONFLICT DO NOTHING");
      for await (const raw of zip.lines(roots, MAX_JSONL_BYTES)) {
        let item: any = null;
        try { item = JSON.parse(raw); } catch { /* skipped below */ }
        const channel = typeof item?.channel === "string" ? plan.target(item.channel) : null;
        if (!channel || typeof item.rootMsgid !== "string" || !MSGID.test(item.rootMsgid)) continue;
        // A root id that already belongs to another channel here is left as it is.
        const owned = db.query("SELECT channel FROM reply_threads WHERE root_msgid = ?").get(item.rootMsgid) as { channel: string } | null;
        if (owned && owned.channel !== channel) continue;
        report.replyThreads.roots += add.run(item.rootMsgid, channel, typeof item.rootAuthor === "string" && NICK.test(item.rootAuthor) ? item.rootAuthor : "").changes;
        kept.add(item.rootMsgid);
      }
    }
    const replies = zip.entry("reply-threads/messages.jsonl");
    if (replies) {
      const add = db.query("INSERT INTO reply_thread_msgs (msgid, root_msgid, nick, at) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING");
      for await (const raw of zip.lines(replies, MAX_JSONL_BYTES)) {
        let item: any = null;
        try { item = JSON.parse(raw); } catch { /* skipped below */ }
        if (typeof item?.msgid !== "string" || !MSGID.test(item.msgid) || !kept.has(item.rootMsgid) || typeof item.nick !== "string" || !NICK.test(item.nick) || !Number.isSafeInteger(item.at)) continue;
        report.replyThreads.messages += add.run(item.msgid, item.rootMsgid, item.nick, item.at).changes;
      }
    }
    return report;
  } finally {
    await zip.close();
  }
}
