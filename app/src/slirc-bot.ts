import webpush from "web-push";
import { db, vapidKeys } from "./db.ts";
import { IrcClient, type ParsedMessage } from "./irc.ts";
import { matchesMention } from "./mention.ts";
import { isMember, recordValidatedPublicAuthorMessage, reopenDirectOnMessage, watchedChannels, asciiFold } from "./rooms.ts";
import { publish } from "./live.ts";
import { createHmac } from "node:crypto";
import { accountByNick, allAccounts, ergo } from "./accounts.ts";
import { isConcat } from "../shared/multiline.ts";
import { agentMetadata } from "./agent-session.ts";
import { apnsPayload, deadToken, sendApns, type ApnsEnvironment } from "./apns.ts";
import { deadFcmToken, fcmPayload, sendFcm } from "./fcm.ts";
import { apnsConfig, fcmConfig } from "./config.ts";
import { configuredAppOrigin } from "./request-security.ts";
import { hasBlocked } from "./safety.ts";
import { indexMessage, isChannelBackfilled, markChannelBackfilled, removeIndexedMessage } from "./message-search.ts";
import { pageHistoryResult } from "./history.ts";

export function vapidContact(env: NodeJS.ProcessEnv = process.env): string | null {
  const direct = env.VAPID_CONTACT?.trim();
  if (direct) return direct;
  const from = env.RESEND_FROM?.trim();
  if (!from) return null;
  const angle = from.match(/<([^<>\s]+@[^<>\s]+)>/);
  const address = (angle ? angle[1] : from).trim();
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(address) ? `mailto:${address}` : null;
}

let configuredVapidContact: string | null = null;
function ensureVapidDetails(): boolean {
  const contact = vapidContact();
  if (!contact) return false;
  if (configuredVapidContact !== contact) {
    const { publicKey, privateKey } = vapidKeys();
    webpush.setVapidDetails(contact, publicKey, privateKey);
    configuredVapidContact = contact;
  }
  return true;
}

function nickOf(prefix?: string) {
  return (prefix || "").split("!", 1)[0];
}

// Where a notification opens: the channel or thread, or for a DM the conversation with its sender,
// since the DM route takes the other person's nick rather than the #dm-* channel name.
export function pushUrl(target: string, from = ""): string {
  if (/^#dm-/i.test(target)) return /^[a-z0-9][a-z0-9_-]{0,31}$/i.test(from) ? `/dm/${from}` : "/";
  return target.startsWith("#") ? `/#${target.slice(1)}` : "/";
}

let apnsMissingLogged = false;
let fcmMissingLogged = false;
async function notify(nick: string, title: string, body: string, tag: string, url = "/", thread = "") {
  // The Mac app shows this with its own notifications while a page of this workspace is open
  // (app/client/native-shell.ts). Browser tabs ignore it.
  publish(nick, "notify", { title, body, tag, url });
  await notifyDevices(nick, title, body, tag, url, thread);
  const rows = db.query("SELECT endpoint, p256dh, auth FROM subscriptions WHERE nick = ?").all(nick) as { endpoint: string; p256dh: string; auth: string }[];
  if (!rows.length) return;
  if (!ensureVapidDetails()) {
    console.error("push skipped: VAPID_CONTACT (or RESEND_FROM) required");
    return;
  }
  for (const row of rows) {
    try {
      await webpush.sendNotification({ endpoint: row.endpoint, keys: { p256dh: row.p256dh, auth: row.auth } }, JSON.stringify({ title, body, tag, url }));
    } catch (error) {
      const status = (error as { statusCode?: number }).statusCode;
      if (status === 404 || status === 410) db.query("DELETE FROM subscriptions WHERE endpoint = ?").run(row.endpoint);
      else console.error("push failed:", error);
    }
  }
}

// Mobile app devices: iPhone through APNs, Android through FCM.
async function notifyDevices(nick: string, title: string, body: string, tag: string, url: string, thread: string) {
  const rows = db.query("SELECT token, environment, platform FROM native_devices WHERE nick = ?").all(nick) as { token: string; environment: ApnsEnvironment; platform?: string }[];
  if (!rows.length) return;
  const origin = configuredAppOrigin();
  const subtitle = pushSubtitle(origin);

  const apnsRows = rows.filter((row) => (row.platform || "apns") === "apns");
  if (apnsRows.length) {
    const config = apnsConfig();
    if (!config) {
      if (!apnsMissingLogged) console.error("iPhone push skipped: APNS_KEY, APNS_KEY_ID, APNS_TEAM_ID and APNS_TOPIC are not all set");
      apnsMissingLogged = true;
    } else {
      const payload = apnsPayload({ title, subtitle, body, url, thread, origin });
      for (const row of apnsRows) {
        // A malformed key throws while signing; the message names the failure, never the key.
        const { status, reason } = await sendApns(row, payload, tag, config).catch((error: unknown) => ({ status: 0, reason: error instanceof Error ? error.message : "send failed" }));
        if (status === 200) continue;
        if (deadToken(status, reason)) db.query("DELETE FROM native_devices WHERE token = ?").run(row.token);
        else console.error(`iPhone push failed: ${status || "no answer"} ${reason}`);
      }
    }
  }

  const fcmRows = rows.filter((row) => row.platform === "fcm");
  if (fcmRows.length) {
    const config = fcmConfig();
    if (!config) {
      if (!fcmMissingLogged) console.error("Android push skipped: FCM_SERVICE_ACCOUNT_JSON (or FCM_PROJECT_ID, FCM_CLIENT_EMAIL, FCM_PRIVATE_KEY) not set");
      fcmMissingLogged = true;
    } else {
      const payload = fcmPayload({ title, subtitle, body, url, thread, origin }, tag);
      for (const row of fcmRows) {
        const { status, reason } = await sendFcm(row.token, payload, config);
        if (status >= 200 && status < 300) continue;
        if (deadFcmToken(status, reason)) db.query("DELETE FROM native_devices WHERE token = ?").run(row.token);
        else console.error(`Android push failed: ${status || "no answer"} ${reason}`);
      }
    }
  }
}

function preference(nick: string) {
  return db.query("SELECT preference FROM notification_prefs WHERE nick = ?").get(nick) as { preference: string } | null;
}

// Multiline messages arrive as one BATCH of PRIVMSGs; notify once with the
// joined text instead of once per line.
const multiline = new Map<string, { from: string; target: string; lines: string[]; edit: boolean; msgid: string; account: string; at: number; replyRoot: string; replaces: string }>();
// Active CHATHISTORY batches being read for search backfill; ignored by live notification handling.
const chathistoryBatches = new Set<string>();

export function wantsChannelPush(nick: string, _from: string, text: string): boolean {
  const pref = preference(nick)?.preference || "all";
  if (pref === "none") return false;
  return pref === "all" || matchesMention(text, nick);
}

// The name the app shows for an agent (its session name, as /auth/me sends it); null for people and
// removed agents, which keep their nick.
function agentName(nick: string): string | null {
  return agentMetadata(nick)?.name || null;
}

// Push text is read outside the app, so an agent's `@nick` reads as its display name, like the chip
// in the transcript. Only the notification changes; matching and the IRC line keep the nick.
export function pushText(text: string, nameOf: (nick: string) => string | null = agentName): string {
  return text.replace(/(^|[^\w@])@([\w\-\[\]\\^{}|`]+)/g, (all, lead: string, nick: string) => {
    const name = nameOf(nick);
    return name ? lead + name : all;
  });
}

// Push title uses an agent's display name when available, and omits internal #dm-* room names.
export function pushTitle(from: string, target: string, nameOf: (nick: string) => string | null = agentName): string {
  const sender = nameOf(from) || from;
  return /^#dm-/i.test(target) ? sender : `${sender} in ${target}`;
}

const OWN_HOST = "app.slirc.org";
const TENANT_SUFFIX = ".slirc.app";

// Workspace name from the configured origin, matching client/workspace-mark.ts workspaceName().
export function pushSubtitle(origin: string): string {
  if (!origin) return "";
  let host = "";
  try { host = new URL(origin).hostname.toLowerCase().replace(/\.$/, ""); } catch { return ""; }
  if (!host) return "";
  if (host === OWN_HOST) return "Slirc";
  if (host.endsWith(TENANT_SUFFIX)) return host.slice(0, -TENANT_SUFFIX.length);
  return host.split(".")[0] || host;
}

async function notifyChannel(from: string, target: string, text: string, channels: Set<string>) {
  if (!channels.has(target.toLowerCase())) return;
  let title: string | null = null;
  let shown: string | null = null;
  for (const { nick } of allAccounts()) {
    if (nick === from || !isMember(nick, target) || hasBlocked(nick, from)) continue;
    if (wantsChannelPush(nick, from, text)) await notify(nick, title ??= pushTitle(from, target), shown ??= pushText(text), `channel:${from}:${chars(text, 40)}`, pushUrl(target, from), target.toLowerCase());
  }
}

// A DM message reopens the pair for anyone who closed it, and tells both people's tabs so a DM they
// do not hold yet (closed, or started by the other side) appears without a reload.
export function reopenDirect(target: string, from = "") {
  if (!/^#dm-/i.test(target)) return;
  // The blocker's list keeps the DM hidden, so their tabs are not told about it.
  for (const nick of reopenDirectOnMessage(target)) if (!from || !hasBlocked(nick, from)) publish(nick, "direct", { channel: target.toLowerCase() });
}

// ponytail: tags are used as notification dedupe keys; a slice keeps them bounded.
function chars(text: string, limit: number) {
  return text.length > limit ? text.slice(0, limit) : text;
}

// Numerics Ergo answers a refused JOIN with. A DM's channel_members rows land before Ergo creates
// the room, so the 5 s sync can JOIN too early (403, or 473 before the relay's +I). Forgetting the
// channel lets the next sync try again; remembering it kept the relay out of that DM for good, and
// "Can read my DMs" then got FAIL INVALID_TARGET for it.
const JOIN_REFUSED = new Set(["403", "405", "471", "473", "474", "475", "477", "489"]);
export function forgetRefusedJoin(m: ParsedMessage, channels: Set<string>): boolean {
  if (!JOIN_REFUSED.has(m.command)) return false;
  return channels.delete((m.params[1] || "").toLowerCase());
}

function messageTime(tags: ParsedMessage["tags"]): number {
  const parsed = tags.time ? Date.parse(tags.time) : NaN;
  return Number.isFinite(parsed) && parsed > 0 ? parsed : Date.now();
}

// Index a batch of CHATHISTORY items (including nested draft/multiline batches) into the FTS5 table.
export function indexHistoryItems(channel: string, items: readonly ParsedMessage[]): number {
  const batches = new Map<string, { from: string; account: string; lines: string[]; msgid: string; at: number; replyRoot: string; replaces: string }>();
  const batchOrder: string[] = [];
  let indexed = 0;

  for (const item of items) {
    if (item.command === "BATCH") {
      const ref = item.params[0] || "";
      if (ref.startsWith("+") && item.params[1] === "draft/multiline") {
        const id = ref.slice(1);
        batches.set(id, {
          from: nickOf(item.prefix),
          account: item.tags.account || "",
          lines: [],
          msgid: item.tags.msgid || "",
          at: messageTime(item.tags),
          replyRoot: item.tags["+reply"] || "",
          replaces: item.tags["+draft/edit"] || "",
        });
        batchOrder.push(id);
      }
      continue;
    }
    if (item.command !== "PRIVMSG") continue;
    const batchId = item.tags.batch;
    const batch = batchId ? batches.get(batchId) : undefined;
    const text = item.params[1] || "";
    if (batch) {
      if (!batch.from) batch.from = nickOf(item.prefix);
      if (!batch.account && item.tags.account) batch.account = item.tags.account;
      if (!batch.msgid && item.tags.msgid) batch.msgid = item.tags.msgid;
      if (isConcat(item.tags) && batch.lines.length) batch.lines[batch.lines.length - 1] += text;
      else batch.lines.push(text);
      continue;
    }
    const from = nickOf(item.prefix);
    const msgid = item.tags.msgid || "";
    if (!from || from === "slirc" || !msgid) continue;
    if (indexMessage({
      msgid,
      channel,
      author: from,
      account: item.tags.account || "",
      body: text,
      at: messageTime(item.tags),
      replyRoot: item.tags["+reply"] || "",
      replaces: item.tags["+draft/edit"] || "",
    })) indexed += 1;
  }

  for (const id of batchOrder) {
    const batch = batches.get(id);
    if (!batch || !batch.from || batch.from === "slirc" || !batch.msgid) continue;
    if (indexMessage({
      msgid: batch.msgid,
      channel,
      author: batch.from,
      account: batch.account,
      body: batch.lines.join("\n"),
      at: batch.at,
      replyRoot: batch.replyRoot,
      replaces: batch.replaces,
    })) indexed += 1;
  }

  return indexed;
}

const BACKFILL_PAGE_SIZE = 200;
const BACKFILL_MAX_PAGES = 20;

async function backfillChannelHistory(client: IrcClient, channel: string): Promise<void> {
  if (isChannelBackfilled(channel)) return;
  let before = "*";
  for (let page = 0; page < BACKFILL_MAX_PAGES; page++) {
    const { items, complete } = await pageHistoryResult(client, channel, before, BACKFILL_PAGE_SIZE, 8_000, true);
    if (!complete) return;
    if (!items.length) {
      markChannelBackfilled(channel);
      return;
    }
    indexHistoryItems(channel, items);
    const oldest = items.map((item) => item.tags.time).filter(Boolean).sort()[0];
    if (!oldest || items.length < BACKFILL_PAGE_SIZE) {
      markChannelBackfilled(channel);
      return;
    }
    before = `timestamp=${oldest}`;
  }
  markChannelBackfilled(channel);
}

export function isChathistoryReplay(m: ParsedMessage, batches: Set<string>): boolean {
  if (m.command === "BATCH") {
    const ref = m.params[0] || "";
    const id = ref.slice(1);
    if (ref.startsWith("+") && (m.params[1] === "chathistory" || (m.tags.batch && batches.has(m.tags.batch)))) {
      batches.add(id);
      return true;
    }
    if (ref.startsWith("-") && batches.has(id)) {
      batches.delete(id);
      return true;
    }
    return !!(m.tags.batch && batches.has(m.tags.batch));
  }
  return !!(m.tags.batch && batches.has(m.tags.batch));
}

async function handle(m: ParsedMessage, channels: Set<string>, onJoined?: (channel: string) => void) {
  if (forgetRefusedJoin(m, channels)) return;
  if (isChathistoryReplay(m, chathistoryBatches)) return;
  if (m.command === "JOIN") {
    const joined = (m.params[0] || "").toLowerCase();
    if (nickOf(m.prefix).toLowerCase() === "slirc" && joined.startsWith("#")) onJoined?.(joined);
    return;
  }
  if (m.command === "REDACT") {
    const [target = "", msgid = ""] = m.params;
    if (target && msgid) removeIndexedMessage(msgid, target);
    return;
  }
  if (m.command === "BATCH") {
    const ref = m.params[0] || "";
    const id = ref.slice(1);
    if (ref.startsWith("+") && m.params[1] === "draft/multiline") {
      multiline.set(id, {
        from: nickOf(m.prefix),
        target: m.params[2] || "",
        lines: [],
        edit: isEdit(m.tags),
        msgid: m.tags.msgid || "",
        account: m.tags.account || "",
        at: messageTime(m.tags),
        replyRoot: m.tags["+reply"] || "",
        replaces: m.tags["+draft/edit"] || "",
      });
    } else if (ref.startsWith("-")) {
      const batch = multiline.get(id);
      if (batch) {
        multiline.delete(id);
        const body = batch.lines.join("\n");
        if (batch.from && batch.from !== "slirc" && channels.has(batch.target.toLowerCase())) {
          if (batch.msgid) {
            indexMessage({
              msgid: batch.msgid,
              channel: batch.target,
              author: batch.from,
              account: batch.account,
              body,
              at: batch.at,
              replyRoot: batch.replyRoot,
              replaces: batch.replaces,
            });
          }
          reopenDirect(batch.target, batch.from);
        }
        if (!batch.edit) await notifyChannel(batch.from, batch.target, body, channels);
      }
    }
    return;
  }
  if (m.command !== "PRIVMSG") return;
  const from = nickOf(m.prefix);
  const [target, text = ""] = m.params;
  if (/^#t-/i.test(target)) db.query("UPDATE threads SET last_activity = ? WHERE channel = ?").run(Date.now(), target.toLowerCase());
  if (!from || from === "slirc" || !channels.has(target.toLowerCase())) return;
  const author = typeof m.tags.account === "string" ? accountByNick(m.tags.account) : null;
  if (author && author.kind === "human" && author.verifiedAt && asciiFold(author.nick) === asciiFold(from) && m.tags.msgid) {
    recordValidatedPublicAuthorMessage(author.id, target, m.tags.msgid);
  }
  const batch = typeof m.tags.batch === "string" ? multiline.get(m.tags.batch) : null;
  if (batch) {
    if (!batch.msgid && m.tags.msgid) batch.msgid = m.tags.msgid;
    if (!batch.account && m.tags.account) batch.account = m.tags.account;
    // A concat part continues the line before it (a long line cut to fit Ergo's 512 bytes).
    if (isConcat(m.tags) && batch.lines.length) batch.lines[batch.lines.length - 1] += text;
    else batch.lines.push(text);
    return;
  }
  if (m.tags.msgid) {
    indexMessage({
      msgid: m.tags.msgid,
      channel: target,
      author: from,
      account: m.tags.account || "",
      body: text,
      at: messageTime(m.tags),
      replyRoot: m.tags["+reply"] || "",
      replaces: m.tags["+draft/edit"] || "",
    });
  }
  reopenDirect(target, from);
  if (!isEdit(m.tags)) await notifyChannel(from, target, text, channels);
}

// An edit (+draft/edit) changes a message people already saw, so it is not news worth a push.
export function isEdit(tags: ParsedMessage["tags"]): boolean {
  return typeof tags["+draft/edit"] === "string" && tags["+draft/edit"] !== "";
}

// The relay signs in like every other internal client, so an instance that requires SASL from
// everyone (a private workspace) still gets notifications. Its password is derived from the oper
// secret: nothing new to store, and it never leaves the server. Without ERGO_OPER_PASS the relay
// connects unauthenticated as before, which only works where Ergo exempts the app's network.
export function relayPassword(): string | null {
  const operPass = process.env.ERGO_OPER_PASS;
  return operPass ? createHmac("sha256", operPass).update("slirc-relay").digest("base64url") : null;
}

export async function relayCredentials(): Promise<{ saslUser: string; saslPass: string } | null> {
  const saslPass = relayPassword();
  if (!saslPass) return null;
  const registered = await ergo("/v1/ns/saregister", { accountName: "slirc", passphrase: saslPass });
  if (!registered.success && registered.errorCode !== "ACCOUNT_EXISTS") throw new Error(registered.error || "Could not create the slirc relay account.");
  const updated = await ergo("/v1/ns/passwd", { accountName: "slirc", passphrase: saslPass });
  if (!updated.success) throw new Error(updated.error || "Could not set the slirc relay password.");
  return { saslUser: "slirc", saslPass };
}

async function connect() {
  const channels = new Set<string>();
  let syncTimer: ReturnType<typeof setInterval> | undefined;
  let retrying = false;
  const reconnect = () => {
    if (retrying) return;
    retrying = true;
    if (syncTimer) clearInterval(syncTimer);
    setTimeout(() => void connect(), 3_000);
  };
  let credentials: Awaited<ReturnType<typeof relayCredentials>>;
  try { credentials = await relayCredentials(); }
  catch (error) {
    console.error("slirc relay account:", error instanceof Error ? error.message : error);
    reconnect();
    return;
  }
  let alive = true;
  const backfillQueue: string[] = [];
  const backfillQueued = new Set<string>();
  let backfilling = false;
  const drainBackfill = async () => {
    if (backfilling) return;
    backfilling = true;
    try {
      while (alive && backfillQueue.length) {
        const channel = backfillQueue.shift()!;
        backfillQueued.delete(channel);
        if (!channels.has(channel) || isChannelBackfilled(channel)) continue;
        await backfillChannelHistory(client, channel).catch(() => {});
      }
    } finally {
      backfilling = false;
    }
  };
  const enqueueBackfill = (channel: string) => {
    if (!alive || isChannelBackfilled(channel) || backfillQueued.has(channel)) return;
    backfillQueued.add(channel);
    backfillQueue.push(channel);
    void drainBackfill();
  };
  const client = new IrcClient({
    host: process.env.ERGO_HOST || "127.0.0.1",
    port: Number(process.env.ERGO_PORT || 6667),
    nick: "slirc",
    realname: "notification relay",
    ...credentials,
    // Without these Ergo strips the `account` and `msgid` tags, and public-author evidence
    // (the fix for dead Message actions on people met in open channels) never records.
    capabilities: ["account-tag", "message-tags", "batch", "draft/multiline", "server-time", "draft/message-redaction", "draft/chathistory"],
    onMessage: (message) => void handle(message, channels, enqueueBackfill),
    onClose: () => {
      alive = false;
      chathistoryBatches.clear();
      reconnect();
    },
  });
  client.connect().then(() => {
    client.send("MODE slirc +B");
    const sync = () => {
      const watched = new Set(watchedChannels());
      for (const channel of watched) if (!channels.has(channel)) {
        channels.add(channel);
        client.send(`JOIN ${channel}`);
      }
      for (const channel of channels) if (!watched.has(channel)) {
        channels.delete(channel);
        client.send(`PART ${channel}`);
      }
    };
    sync();
    syncTimer = setInterval(sync, 5_000);
  }).catch((error) => {
    console.error("slirc connect failed:", error);
    reconnect();
  });
}

export function startSlircBot() {
  void connect();
}
