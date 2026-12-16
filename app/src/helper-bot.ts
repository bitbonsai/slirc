import { accountByNick, ergo } from "./accounts.ts";
import { unregisterAgent } from "./agent-accounts.ts";
import { db } from "./db.ts";
import { accountIrcPassword } from "./irc-key.ts";
import { enabledHelpers, ergoOperUser } from "./config.ts";
import { answerFromDocs, plainRelativeLinks, selfReply, sourceLabel } from "./help-docs.ts";
import { IrcClient, sanitizeLine, type ParsedMessage } from "./irc.ts";
import { createHelperTyping } from "./helper-typing.ts";
import { afterNick, matchesAtMention, matchesMention } from "./mention.ts";
import { reactionLine } from "../shared/reactions.ts";
import { alreadyOpenLines, announceLines, canClose, closePoll, createPoll, duePolls, openPoll, parsePoll, pollIntent, POLL_EXAMPLE, tallyLines, voteIn, votes } from "./polls.ts";
import { openDirectConversation } from "./direct.ts";
import { pageHistory, pageHistoryResult } from "./history.ts";
import { directConversation, isMember } from "./rooms.ts";
import { addReminder, cancelReminder, claimAutoResend, claimReminder, describeListWhen, describeSetWhen, dueReminders, userTimeZone, markSendingUncertain, markStaleSendingUncertain, parseReminder, pendingReminders, releaseReminder, reminderAckMatches, reminderByCid, retryReminder, settleReminder, unresolvedReminders, type Row } from "./reminders.ts";
import { HELPER_NICKS as HELPERS } from "../shared/service-bots.ts";

const nickOf = (prefix?: string) => (prefix || "").split("!", 1)[0];
const host = () => process.env.ERGO_HOST || "127.0.0.1";
const port = () => Number(process.env.ERGO_PORT || 6667);

const helpRoom = () => (process.env.HELP_ROOM || "#help").toLowerCase();

const SERVICE_NICKS = new Set(["histserv", "chanserv", "nickserv", "operserv", "global", "slirc", ergoOperUser().toLowerCase(), "pushbot"]);

export async function ensureHelperAccounts(): Promise<void> {
  const helpers = enabledHelpers();
  for (const nick of helpers) {
    const existing = db.query("SELECT kind FROM accounts WHERE nick = ? COLLATE NOCASE").get(nick) as { kind: string } | null;

    if (existing && existing.kind !== "bot") {
      console.error(`helper ${nick} skipped: a ${existing.kind} account already uses that nick`);
      continue;
    }

    const now = Date.now();
    db.query(`INSERT INTO accounts (nick, email, irc_password_gen, role, kind, owner, verified_at, provisional_expires_at, created_at)
              VALUES (?, ?, 0, 'member', 'bot', NULL, ?, NULL, ?)
              ON CONFLICT(nick) DO UPDATE SET owner = NULL`)
      .run(nick, `${nick}@helpers.invalid`, now, now);
    const password = helperPassword(nick);
    const registered = await ergo("/v1/ns/saregister", { accountName: nick, passphrase: password });
    if (!registered.success && registered.errorCode !== "ACCOUNT_EXISTS") throw new Error(registered.error || `Could not create the ${nick} helper account.`);
    const updated = await ergo("/v1/ns/passwd", { accountName: nick, passphrase: password });
    if (!updated.success) throw new Error(updated.error || `Could not set the ${nick} helper password.`);
  }

  if (helpers.includes("help")) db.query("INSERT INTO channel_members (channel, nick) VALUES (?, 'help') ON CONFLICT DO NOTHING").run(helpRoom());
}

function helperPassword(nick: string): string {
  const row = db.query("SELECT account_id, irc_password_gen FROM accounts WHERE nick = ? COLLATE NOCASE").get(nick) as
    { account_id: string; irc_password_gen: number | null } | null;
  return row ? accountIrcPassword(row) : "";
}

export const AMBIENT_NICKS = ["nadia", "oskar", "lior"] as const;
export async function retireAmbientAccounts(): Promise<void> {
  for (const nick of AMBIENT_NICKS) {
    const row = db.query("SELECT 1 FROM accounts WHERE nick = ? COLLATE NOCASE AND email LIKE '%@ambient.invalid'").get(nick);
    if (!row) continue;
    try {
      if (process.env.ERGO_API_MOCK !== "true") await unregisterAgent(nick, helperPassword(nick));
    } catch (error) {
      console.error(`ambient account ${nick} still registered on Ergo:`, error instanceof Error ? error.message : error);
      continue;
    }
    db.query("DELETE FROM channel_members WHERE nick = ? COLLATE NOCASE").run(nick);
    db.query("DELETE FROM profiles WHERE account = ? COLLATE NOCASE").run(nick);
    db.query("DELETE FROM accounts WHERE nick = ? COLLATE NOCASE").run(nick);
  }
}

function usage(nick: string): string {
  return `Try: @${nick} in 20m stretch · @${nick} tomorrow 9:00 call Sam · @${nick} list`;
}

const helpHistory = new Map<string, { question: string; answer: string; at: number }[]>();
const HELP_HISTORY_TTL_MS = 15 * 60_000;

const ACK_EMOJI = "👋";

function reactTo(client: IrcClient, target: string, msgid: string | undefined): void {
  if (msgid) client.send(reactionLine(target, msgid, ACK_EMOJI));
}

export async function helpReply(from: string, question: string, ambient = false): Promise<{ text: string; react: boolean }> {
  if (!question || /^help$/i.test(question)) {
    return { react: false, text: selfReply() };
  }
  const key = from.toLowerCase();
  const now = Date.now();
  const previous = (helpHistory.get(key) || []).filter((item) => item.at > now - HELP_HISTORY_TTL_MS).slice(-4);
  const conversation = previous.map((item) => `Person: ${item.question}\nHelp: ${item.answer}`).join("\n\n");
  const answer = await answerFromDocs(question, { conversation });

  if (answer.kind === "react" || (ambient && answer.kind === "smalltalk")) return { react: true, text: "" };
  const text = answer.source ? `${plainRelativeLinks(answer.text)} · [${sourceLabel(answer.source)}](${answer.source})` : plainRelativeLinks(answer.text);
  const history = [...previous, { question, answer: text, at: now }].slice(-4);
  helpHistory.set(key, history);
  return { react: false, text };
}

const reminderText = (text: string) => text.replace(/^(me\s+)?to\s+/i, "").trim();

export function deliveredReminderText(text: string): string {
  const match = text.match(/^"(.+)"\s+(https?:\/\/\S+)$/);
  return match ? `> ${match[1]} ${match[2]}` : text;
}

const LIST_COMMAND = /^(?:list|reminders?)$/i;

function reminderLine(row: Row, index: number, zone: string, now: number): string {
  const text = reminderText(row.text);
  const link = text.match(/(?:^|\s)(https?:\/\/\S+)$/)?.[1];
  const about = (link ? text.slice(0, -link.length) : text).trim();
  const clipped = about.length > 200 ? `${about.slice(0, 199).trimEnd()}…` : about;
  const status = row.state === "uncertain" ? "may not have sent" : row.state === "sending" ? "sending" : "";
  const parts = [`${index + 1}. ${describeListWhen(row.fire_at, zone, now)}`, clipped, link ?? "", status];
  return parts.filter(Boolean).join(" · ");
}

function reminderList(from: string, now = Date.now()): string {
  const rows = pendingReminders(from);
  if (!rows.length) return "No reminders yet. Try @remind in 20m stretch";
  const zone = userTimeZone(from);
  const shown = rows.slice(0, 6).map((row, index) => reminderLine(row, index, zone, now));
  if (rows.length > 6) shown.push(`…and ${rows.length - 6} more`);
  const unsent = rows.slice(0, 6).findIndex((row) => row.state === "uncertain");
  const hints = ["To cancel one: @remind cancel 1", ...(unsent >= 0 ? [`To send one again: @remind resend ${unsent + 1}`] : [])];
  return [`Your reminders (${rows.length}):`, ...shown, ...hints].join("\n");
}

function cancelListedReminder(from: string, number: number): string | null {
  const row = pendingReminders(from).slice(0, 6)[number - 1];
  if (!row) return null;
  const uncertain = row.state === "sending" || row.state === "uncertain";
  if (!cancelReminder(from, row.id)) return null;
  return uncertain ? "Cancelled. It may already have been delivered; I can't retract it." : "Cancelled.";
}

function resendListedReminder(from: string, number: number): string | null {
  const row = pendingReminders(from).slice(0, 6)[number - 1];
  if (!row) return null;
  if (row.state !== "uncertain") return row.state === "sending" ? "That one is sending now." : "That one hasn't fired yet.";
  return retryReminder(from, row.id) ? "Sending it again now." : "That one is sending now.";
}

export function scheduleReminder(from: string, channel: string, fireAt: number, text: string, link = ""): string {
  const cleanText = reminderText(text);
  addReminder(from, channel, fireAt, link ? `${cleanText} ${link}` : cleanText);
  return `Reminder ${describeSetWhen(fireAt, userTimeZone(from))}: ${cleanText}`;
}

export function messageLink(room: string, msgid: string): string {
  const origin = process.env.APP_ORIGIN;
  return origin ? new URL(`/?room=${encodeURIComponent(room)}&msg=${encodeURIComponent(msgid)}`, origin).href : "";
}

function localReminderReply(nick: string, from: string, channel: string, request: string, link = "", now = Date.now()): string | null {
  const command = request.trim();
  if (!command || /^help$/i.test(command)) return usage(nick);
  if (LIST_COMMAND.test(command)) return reminderList(from);
  const cancel = command.match(/^(?:cancel|delete|forget)\s+#?(\d+)$/i);
  if (cancel) return cancelListedReminder(from, Number(cancel[1])) ?? "No reminder with that number.";
  const resend = command.match(/^(?:resend|send again|retry)\s+#?(\d+)$/i);
  if (resend) return resendListedReminder(from, Number(resend[1])) ?? "No reminder with that number.";
  const parsed = parseReminder(command, now, userTimeZone(from));
  if (!parsed) return null;
  if (!parsed.text) return "Tell me what to remind you about.";
  return scheduleReminder(from, channel, parsed.fireAt, parsed.text, link);
}

export function reminderReply(nick: string, from: string, channel: string, request: string): string {
  return localReminderReply(nick, from, channel, request) ?? usage(nick);
}

export async function reminderOutcome(nick: string, from: string, channel: string, request: string, now = Date.now(), link = ""): Promise<{ text: string; list: boolean }> {
  if (LIST_COMMAND.test(request.trim())) return { text: reminderList(from, now), list: true };

  const reply = localReminderReply(nick, from, channel, request, link, now);
  return { text: reply ?? usage(nick), list: false };
}

export async function reminderAnswer(nick: string, from: string, channel: string, request: string, now = Date.now(), link = ""): Promise<string> {
  return (await reminderOutcome(nick, from, channel, request, now, link)).text;
}

function pollUsage(nick: string): string {
  return `Try: @${nick} Lunch? pizza, sushi, salad · @${nick} 2 · @${nick} results · @${nick} close · add "for 1h" to close it later and "named" to show who voted`;
}

type PollReply = { lines: string[]; addressed: boolean; private?: boolean; tags?: string };
export const pollTag = (poll: { id: number }) => `+slirc/poll=${poll.id}`;
export const tallyTag = (poll: { id: number }) => `+slirc/poll-tally=${poll.id}`;
export function pollReply(nick: string, from: string, channel: string, request: string, isOp: boolean): PollReply {
  const intent = pollIntent(request);
  if (intent.kind === "help") return { lines: [pollUsage(nick)], addressed: true };
  const open = openPoll(channel);
  if (intent.kind === "results") {
    if (!open) return { lines: ["No open poll here. Start one with @poll Lunch? pizza, sushi, salad"], addressed: true };

    return { lines: tallyLines(open, votes(open)), addressed: false };
  }
  if (intent.kind === "close") {
    if (!open) return { lines: ["No open poll here."], addressed: true };
    if (!canClose(open, from, isOp)) return { lines: [`Only ${open.creator} or a channel op can close this poll.`], addressed: true };
    const closed = closePoll(open);
    onPollChange(closed);
    return { lines: tallyLines(closed, votes(closed), true), addressed: false, tags: tallyTag(closed) };
  }
  if (intent.kind === "vote") {
    const answer = voteIn(channel, from, intent.option);
    if (open) onPollChange(open);
    return { lines: [answer], addressed: false, private: true };
  }
  if (open) return { lines: alreadyOpenLines(open), addressed: true };
  if (intent.kind !== "create") return { lines: [pollUsage(nick)], addressed: true };
  const parsed = parsePoll(intent.text);

  if ("error" in parsed) return { lines: [parsed.field === "closes" ? parsed.error : `${parsed.error} Try: @${nick} ${POLL_EXAMPLE}`], addressed: true };
  const poll = createPoll(channel, from, parsed);
  return { lines: announceLines(poll), addressed: false, tags: pollTag(poll) };
}

let onPollChange: (poll: { id: number; channel: string }) => void = () => {};
export function setPollChangeListener(listener: (poll: { id: number; channel: string }) => void): void {
  onPollChange = listener;
}

export function directPollReply(from: string, text: string): string {
  const match = text.trim().replace(/^@?poll\b[:,]?\s*/i, "").match(/^(#\S+)\s+#?(\d{1,2})\.?$/);
  if (match && isMember(from.toLowerCase(), match[1].toLowerCase())) {
    const answer = voteIn(match[1], from, Number(match[2]));
    const open = openPoll(match[1]);
    if (open) onPollChange(open);
    return answer;
  }
  if (match) return "You are not in that channel.";
  return "Polls run in channels: start one there with @poll Lunch? pizza, sushi. To vote privately from here: /msg poll #channel 2";
}

export const mentionedIn = (self: string, text: string) => (self === "poll" ? matchesAtMention(text, self) : matchesMention(text, self));
const addressedDirectly = (target: string) => !target.startsWith("#") || /^#dm-/i.test(target);

const addressedTo = (target: string, nick: string, text: string) => (addressedDirectly(target) ? text : `@${nick} ${text}`);

const outbox = new Map<string, { channel: string; text: string; onSent?: () => void; tags?: string }[]>();
const flushers = new Map<string, () => void>();
export function helperSay(nick: string, channel: string, lines: string[], onSent?: () => void, tags?: string): void {
  const key = nick.toLowerCase();
  const queue = outbox.get(key) || [];
  lines.forEach((text, index) => queue.push({ channel: channel.toLowerCase(), text, onSent: index === lines.length - 1 ? onSent : undefined, tags }));
  outbox.set(key, queue);
  flushers.get(key)?.();
}

export function deliveryChannel(reminder: { nick: string }, joined: Set<string>, helper: string): string | null {
  const dm = directConversation(reminder.nick, helper)?.channel;
  return dm && joined.has(dm) ? dm : null;
}

export type ReminderTransport = { send: (line: string) => boolean; canEcho: boolean; cid: () => string; ergoStarted?: string | null; conn?: string };

export const RECONCILE_PAGE_SIZE = 100;
export const RECONCILE_PAGE_TIMEOUT_MS = 8_000;
export const RECONCILE_MAX_PAGES = 20;
export const RECONCILE_DEADLINE_MS = 30_000;

export function deliverDueReminders(transport: ReminderTransport, joined: Set<string>, helper: string): number {
  let sent = 0;
  for (const reminder of dueReminders()) {
    const target = deliveryChannel(reminder, joined, helper);
    if (!target) {

      try {
        if (!directConversation(reminder.nick, helper)) {
          openDirectConversation(reminder.nick, helper).catch((error) => console.error(`remind DM channel failed for ${reminder.nick}:`, error));
        }
      } catch (error) {
        console.error(`remind DM unavailable for ${reminder.nick}:`, error instanceof Error ? error.message : error);
      }
      continue;
    }

    if (!transport.canEcho) continue;
    const body = sanitizeLine(addressedTo(target, reminder.nick, deliveredReminderText(reminderText(reminder.text))));
    const cid = transport.cid();

    if (!claimReminder(reminder.id, cid, target, body, transport.ergoStarted ?? null, transport.conn ?? null)) continue;
    let wrote = false;
    try {
      wrote = transport.send(`@+slirc/cid=${cid} PRIVMSG ${target} :${body}`);
    } catch (error) {

      console.error(`remind send failed for ${reminder.nick}:`, error instanceof Error ? error.message : error);
      continue;
    }
    if (!wrote) releaseReminder(reminder.id);
    else sent++;
  }
  return sent;
}

export function ackReminderEcho(message: ParsedMessage, helper: string): boolean {
  const cid = message.tags["+slirc/cid"];
  if (!cid) return false;
  const row = reminderByCid(cid);
  if (!row || !reminderAckMatches(row, message, helper)) return false;
  return settleReminder(row.id, message.tags.msgid || "", message.tags.time || "");
}

export function dropReplayMessage(message: ParsedMessage, replayBatches: Set<string>): boolean {
  if (message.command === "BATCH") {
    const ref = message.params[0] || "";
    const refId = ref.slice(1);
    if (ref.startsWith("+")) {
      if (message.params[1] === "chathistory" || (message.tags.batch && replayBatches.has(message.tags.batch))) replayBatches.add(refId);
    } else if (ref.startsWith("-")) {
      replayBatches.delete(refId);
    }
    return true;
  }
  return message.command === "PRIVMSG" && !!message.tags.batch && replayBatches.has(message.tags.batch);
}

const HISTORY_SKEW_MS = 60_000;

export type HistoryProof = "found" | "absent" | "unknown";
export async function scanReminderHistory(row: Row, helper: string, loadPage: (before: string) => Promise<ParsedMessage[]>, deadline: number): Promise<HistoryProof> {
  let before = "*";
  for (let page = 0; page < RECONCILE_MAX_PAGES && Date.now() < deadline; page++) {
    let items: ParsedMessage[];
    try { items = await loadPage(before); } catch { return "unknown"; }
    const match = items.find((message) => reminderAckMatches(row, message, helper));
    if (match) {
      settleReminder(row.id, match.tags.msgid || "", match.tags.time || "");
      return "found";
    }
    if (items.length < RECONCILE_PAGE_SIZE) return "absent";
    const oldest = items.map((message) => message.tags.time).filter(Boolean).sort()[0];
    if (!oldest) return "unknown";
    if (row.attempt_at !== null && Date.parse(oldest) < row.attempt_at - HISTORY_SKEW_MS) return "absent";
    before = `timestamp=${oldest}`;
  }
  return "unknown";
}

export const HELPER_GONE_MS = 150_000;

export function mayAutoResend(row: Row, ergoStarted: string | null, goneSince: number | null, history: HistoryProof, now = Date.now()): boolean {
  if (row.state !== "uncertain" || row.resent_at !== null || row.delivered_at !== null) return false;
  if (!row.cid || !row.target || row.body === null) return false;
  if (!ergoStarted || row.ergo_started !== ergoStarted) return false;
  if (goneSince === null || now - goneSince < HELPER_GONE_MS) return false;
  return history === "absent";
}

export function resendUncertainReminder(row: Row, transport: ReminderTransport): boolean {
  if (!transport.canEcho || !transport.ergoStarted || !transport.conn) return false;
  if (!claimAutoResend(row.id, transport.ergoStarted, transport.conn)) return false;
  try {
    return transport.send(`@+slirc/cid=${row.cid} PRIVMSG ${row.target} :${row.body}`);
  } catch (error) {
    console.error(`remind resend failed for ${row.nick}:`, error instanceof Error ? error.message : error);
    return false;
  }
}

const PROCESS_ID = crypto.randomUUID().slice(0, 8);
const PROCESS_STARTED = Date.now();
const closedConnections = new Map<string, number>();
let connectionCount = 0;
export function connectionGoneSince(conn: string | null): number | null {
  if (!conn) return null;
  if (!conn.startsWith(`${PROCESS_ID}:`)) return PROCESS_STARTED;
  return closedConnections.get(conn) ?? null;
}

const CREATED = /created (.+)$/;

export const CATCH_UP_WINDOW_MS = 10 * 60_000;
export const CATCH_UP_PAGE_SIZE = 100;
const MSGID = /^[A-Za-z0-9_-]{1,64}$/;
type CatchUp = { id: number; helper: string; channel: string; msgid: string; inviter: string; requested_at: number };

export function queueHelperCatchUp(helper: string, channel: string, msgid: string, inviter: string, now = Date.now()): boolean {
  if (!(HELPERS as readonly string[]).includes(helper.toLowerCase()) || !MSGID.test(msgid)) return false;
  return db.query("INSERT INTO helper_catchups (helper, channel, msgid, inviter, requested_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING")
    .run(helper.toLowerCase(), channel.toLowerCase(), msgid, inviter.toLowerCase(), now).changes > 0;
}

function catchUpMatches(row: CatchUp, message: ParsedMessage): boolean {
  const author = (message.tags.account || nickOf(message.prefix)).toLowerCase();
  const sent = Date.parse(message.tags.time || "");
  return message.command === "PRIVMSG" && (message.params[0] || "").toLowerCase() === row.channel && author === row.inviter
    && Number.isFinite(sent) && sent > row.requested_at - CATCH_UP_WINDOW_MS && sent <= row.requested_at + 60_000;
}

export async function runCatchUps(helper: string, joined: Set<string>, loadPage: (channel: string) => Promise<ParsedMessage[]>, answer: (message: ParsedMessage) => Promise<void>, now = Date.now()): Promise<number> {
  const rows = db.query("SELECT * FROM helper_catchups WHERE helper = ? AND handled_at IS NULL AND requested_at > ?").all(helper.toLowerCase(), now - CATCH_UP_WINDOW_MS) as CatchUp[];
  let answered = 0;
  for (const row of rows) {
    if (!joined.has(row.channel)) continue;
    if (db.query("UPDATE helper_catchups SET handled_at = ? WHERE id = ? AND handled_at IS NULL").run(now, row.id).changes === 0) continue;
    const message = (await loadPage(row.channel)).find((item) => item.tags.msgid === row.msgid);
    if (!message || !catchUpMatches(row, message)) continue;
    await answer(message);
    answered++;
  }
  return answered;
}

function connect(nick: string, password: string): void {
  const self = nick.toLowerCase();
  const conn = `${PROCESS_ID}:${++connectionCount}`;

  let ergoStarted: string | null = null;
  let goneTimer: ReturnType<typeof setTimeout> | undefined;
  const channels = new Set<string>();

  const ops = new Map<string, Set<string>>();
  let client: IrcClient;
  let syncTimer: ReturnType<typeof setInterval> | undefined;
  let deliverTimer: ReturnType<typeof setInterval> | undefined;
  let retrying = false;

  const replayBatches = new Set<string>();
  let reconciling = false;
  let reconcileQueued = false;

  const answeredIds = new Set<string>();
  let catchingUp = false;

  const reconnect = () => {
    if (retrying) return;
    retrying = true;
    if (syncTimer) clearInterval(syncTimer);
    if (deliverTimer) clearInterval(deliverTimer);
    if (goneTimer) clearTimeout(goneTimer);
    if (guard) clearTimeout(guard);
    closedConnections.set(conn, Date.now());
    setTimeout(() => connect(nick, password), 3_000);
  };

  const guard: ReturnType<typeof setTimeout> = setTimeout(() => { client.quit(); reconnect(); }, 20_000);

  const transport = (): ReminderTransport => ({
    send: (line) => client.send(line),

    canEcho: client.enabledCapabilities.has("echo-message") && client.enabledCapabilities.has("account-tag"),
    cid: () => crypto.randomUUID(),
    ergoStarted,
    conn,
  });

  const deliver = () => {
    if (self === "poll") {
      for (const poll of duePolls()) {

        if (channels.has(poll.channel)) {
          const closed = closePoll(poll);
          say(poll.channel, tallyLines(closed, votes(closed), true).join("\n"), tallyTag(closed));
          onPollChange(closed);
        } else if (!db.query("SELECT 1 FROM channel_members WHERE channel = ? AND nick = 'poll'").get(poll.channel)) onPollChange(closePoll(poll));
      }
      return;
    }
    deliverDueReminders(transport(), channels, nick);

    if (markStaleSendingUncertain(Date.now() - 15_000) > 0) scheduleReconcile();
  };

  const reconcile = async () => {
    if (self !== "remind") return;
    if (reconciling) { reconcileQueued = true; return; }
    reconciling = true;
    try {
      const deadline = Date.now() + RECONCILE_DEADLINE_MS;
      for (const row of unresolvedReminders()) {
        if (Date.now() >= deadline) break;
        const target = (row.target || "").toLowerCase();
        if (!target || !channels.has(target)) continue;
        const proof = await scanReminderHistory(row, nick, async (before) => {
          const page = await pageHistoryResult(client, row.target as string, before, RECONCILE_PAGE_SIZE, RECONCILE_PAGE_TIMEOUT_MS);
          if (!page.complete) throw new Error("history page timed out");
          return page.items;
        }, deadline);
        if (mayAutoResend(row, ergoStarted, connectionGoneSince(row.attempt_conn), proof)) resendUncertainReminder(row, transport());
      }
    } finally {
      reconciling = false;
      if (reconcileQueued) { reconcileQueued = false; void reconcile(); }
    }
  };
  const scheduleReconcile = () => {
    if (self !== "remind") return;
    if (reconciling) { reconcileQueued = true; return; }
    void reconcile();
  };

  const OP_PREFIXES = new Set(["~", "&", "@"]);
  const opsIn = (channel: string) => {
    const set = ops.get(channel) || new Set<string>();
    ops.set(channel, set);
    return set;
  };
  const trackOps = (message: ParsedMessage) => {
    if (message.command === "353") {
      const channel = (message.params[2] || "").toLowerCase();
      for (const entry of (message.params[3] || "").split(" ")) {
        let index = 0;
        while (index < entry.length && "~&@%+".includes(entry[index])) index++;
        const isOp = [...entry.slice(0, index)].some((prefix) => OP_PREFIXES.has(prefix));
        const member = entry.slice(index).split("!", 1)[0].toLowerCase();
        if (!member) continue;
        if (isOp) opsIn(channel).add(member);
        else opsIn(channel).delete(member);
      }
      return;
    }
    if (message.command === "MODE" && (message.params[0] || "").startsWith("#")) {
      const channel = message.params[0].toLowerCase();
      const set = opsIn(channel);
      let adding = true;
      let argument = 2;
      for (const flag of message.params[1] || "") {
        if (flag === "+" || flag === "-") { adding = flag === "+"; continue; }

        if ("qaohvbeI".includes(flag)) {
          const target = (message.params[argument++] || "").toLowerCase();
          if ("qao".includes(flag) && target) adding ? set.add(target) : set.delete(target);
        } else if ("kl".includes(flag) && (adding || flag === "k")) argument++;
      }
    }
  };

  const trackMembership = (message: ParsedMessage) => {
    const channel = (message.params[0] || "").toLowerCase();
    if (!channel) return;
    if (message.command === "JOIN" && nickOf(message.prefix).toLowerCase() === self) {
      channels.add(channel);

      scheduleReconcile();
      void catchUp();
    }
    if (message.command === "PART" && nickOf(message.prefix).toLowerCase() === self) channels.delete(channel);
    if (message.command === "KICK" && (message.params[1] || "").toLowerCase() === self) channels.delete(channel);
  };

  const say = (target: string, text: string, tags = "") => {
    const lines = text.split("\n");
    const tagged = tags ? `@${tags} ` : "";

    if (lines.length === 1 || !client.enabledCapabilities.has("draft/multiline")) return lines.map((line, index) => client.send(`${index ? "" : tagged}PRIVMSG ${target} :${line}`)).every(Boolean);
    const batch = `helper-${crypto.randomUUID().slice(0, 8)}`;
    client.send(`${tagged}BATCH +${batch} draft/multiline ${target}`);
    for (const line of lines) client.send(`@batch=${batch} PRIVMSG ${target} :${line}`);
    return client.send(`BATCH -${batch}`);
  };

  const withTyping = createHelperTyping((line) => client.send(line));

  const handle = async (message: ParsedMessage) => {
    if (message.command === "003") ergoStarted = (message.params.at(-1) || "").match(CREATED)?.[1] ?? null;
    trackMembership(message);
    trackOps(message);

    if (dropReplayMessage(message, replayBatches)) return;

    if (ackReminderEcho(message, self)) return;
    await respond(message);
  };

  const respond = async (message: ParsedMessage) => {
    if (message.command !== "PRIVMSG") return;
    const from = nickOf(message.prefix);
    const [rawTarget, text = ""] = message.params;

    const toMe = rawTarget.toLowerCase() === self;
    if (!from || from.toLowerCase() === self || (!toMe && !channels.has(rawTarget.toLowerCase()))) return;
    const target = toMe ? from : rawTarget;

    if (SERVICE_NICKS.has(from.toLowerCase())) return;
    if ((HELPERS as readonly string[]).includes(from.toLowerCase())) return;
    const sender = accountByNick(from);
    if (sender && sender.kind !== "human") return;

    const account = message.tags.account || from;
    const direct = addressedDirectly(target);
    const mentioned = !direct && mentionedIn(self, text);

    const asked = self === "help" && target.toLowerCase() === helpRoom();
    if (!direct && !mentioned && !asked) return;
    const msgid = message.tags.msgid;
    if (msgid) {
      if (answeredIds.has(msgid)) return;
      answeredIds.add(msgid);
      if (answeredIds.size > 500) answeredIds.delete(answeredIds.values().next().value!);
    }
    const request = direct || mentioned ? afterNick(text, self) : text.trim();
    if (self === "help") {

      const reply = await helpReply(from, request, !direct && !mentioned);

      if (reply.react) {
        reactTo(client, target, message.tags.msgid);
        return;
      }
      client.send(`PRIVMSG ${target} :${addressedTo(target, from, reply.text)}`);
      return;
    }
    if (self === "poll") {
      if (toMe) {
        client.send(`PRIVMSG ${from} :${directPollReply(from, text)}`);
        return;
      }
      const reply = pollReply(self, from, target, request, opsIn(target.toLowerCase()).has(from.toLowerCase()));
      if (reply.private) {
        for (const line of reply.lines) client.send(`NOTICE ${from} :${line}`);
        return;
      }

      await withTyping(target, () => {
        if (reply.addressed) for (const line of reply.lines) client.send(`PRIVMSG ${target} :${addressedTo(target, from, line)}`);
        else say(target, reply.lines.join("\n"), reply.tags);
      });
      return;
    }

    if (!direct) {
      const link = msgid ? messageLink(target, msgid) : "";
      const reply = await reminderAnswer(self, from, target, request, Date.now(), link);
      for (const line of reply.split("\n")) client.send(`NOTICE ${from} :${sanitizeLine(line)}`);
      return;
    }
    await withTyping(target, async () => {
      const reply = await reminderAnswer(self, from, target, request);
      say(target, reply);
    });
  };

  const flush = () => {
    const queue = outbox.get(self);
    if (!queue?.length) return;
    const rest: { channel: string; text: string; onSent?: () => void; tags?: string }[] = [];
    for (const item of queue) {

      if (channels.has(item.channel) && say(item.channel, item.text, item.tags)) item.onSent?.();
      else rest.push(item);
    }
    outbox.set(self, rest);
  };
  flushers.set(self, flush);
  const catchUp = async () => {
    if (catchingUp) return;
    catchingUp = true;
    try {
      await runCatchUps(self, channels, (channel) => pageHistory(client, channel, "*", CATCH_UP_PAGE_SIZE, RECONCILE_PAGE_TIMEOUT_MS), respond);
    } catch (error) {
      console.error(`${self} catch-up failed:`, error instanceof Error ? error.message : error);
    } finally {
      catchingUp = false;
    }
  };
  const sync = () => {
    const watched = new Set((db.query("SELECT channel FROM channel_members WHERE nick = ? COLLATE NOCASE").all(nick) as { channel: string }[]).map((row) => row.channel.toLowerCase()));
    for (const channel of watched) if (!channels.has(channel)) client.send(`JOIN ${channel}`);
    flush();

    void catchUp();
    for (const channel of channels) if (!watched.has(channel)) {
      channels.delete(channel);
      client.send(`PART ${channel}`);
    }
  };

  client = new IrcClient({
    host: host(),
    port: port(),
    nick,
    realname: "Slirc room helper",
    saslUser: nick,
    saslPass: password,

    capabilities: ["message-tags", "batch", "draft/multiline", "account-tag", "server-time", "echo-message", "draft/chathistory"],
    onMessage: (message) => void handle(message),
    onClose: reconnect,
  });
  client.connect().then(() => {
    clearTimeout(guard);
    client.send(`MODE ${nick} +B`);
    sync();
    syncTimer = setInterval(sync, 5_000);

    if (self === "remind") {

      markSendingUncertain();
      deliverTimer = setInterval(deliver, 5_000);
      scheduleReconcile();
      goneTimer = setTimeout(scheduleReconcile, HELPER_GONE_MS + 1_000);
    }

    if (self === "poll") deliverTimer = setInterval(deliver, 5_000);
  }).catch(() => {
    clearTimeout(guard);
    client.quit();
    reconnect();
  });
}

export function startHelpers(): void {

  void import("./onboarding.ts").then(({ resumeOnboarding }) => resumeOnboarding()).catch((error) => console.error("onboarding resume:", error));

  for (const nick of enabledHelpers()) {
    const row = db.query("SELECT 1 FROM accounts WHERE nick = ? COLLATE NOCASE AND kind = 'bot'").get(nick);
    const password = row ? helperPassword(nick) : "";
    if (password) connect(nick, password);
  }
}
