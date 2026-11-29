import "./fixture.ts";

process.env.APP_ORIGIN = "https://app.example.test";
process.env.RESEND_API_KEY = "test-key";
process.env.RESEND_FROM = "Slirc <noreply@example.test>";
process.env.EMAIL_INVITE_LIMIT = "9";
delete process.env.MAGIC_LINK_LOG;

import { createHash } from "node:crypto";
import { beforeEach, expect, mock, test } from "bun:test";

const provisionedChannels: string[] = [];
const messages: any[] = [];
let sendOverride: ((message: any, options: any) => Promise<any>) | null = null;
let signalSend: (() => void) | null = null;
const emailSend = mock(async (message: any, options: any) => {
  messages.push(message);
  signalSend?.();
  signalSend = null;
  return sendOverride ? sendOverride(message, options) : { data: { id: "test" }, error: null };
});

mock.module("../src/grants.ts", () => {
  const noop = async () => {};
  return {
    grantChannelOps: noop,
    operClient: noop, readPrivateChannelMode: async () => ({ secret: true, inviteOnly: true }), readDirectChannelReady: async () => false,
    serviceCommand: noop, setAlwaysOn: noop, transferChannel: noop, allowChannelAccess: noop,
    grantChannelAccess: noop, createChannel: async (channel: string) => { provisionedChannels.push(channel); },
    setChannelMode: noop, setChannelTopic: noop, revokeChannelAccess: noop, createDirectChannel: noop,
    createThreadChannel: noop, NotAuthorizedError: class NotAuthorizedError extends Error {}, redactMessage: noop,
    kickChannelMember: noop, makeChannelSecret: noop, makeThreadChannelsSecret: noop, removeFromThreadChannels: noop, makeChannelOpen: noop, clearChannelAccess: noop,
    unregisterChannel: noop, purgeChannelHistory: noop, renameChannel: noop, removeMemberFromIrc: async () => ({ suspended: true }),
  };
});
mock.module("resend", () => ({ Resend: class { emails = { send: emailSend }; } }));

const { db } = await import("../src/db.ts");
const { app } = await import("../src/server.ts");
const sessionHash = (token: string) => createHash("sha256").update(token).digest("hex");
const auth = (token: string) => ({ Cookie: `slirc_session=${token}`, "Content-Type": "application/json" });
const ownerId = () => (db.query("SELECT account_id FROM accounts WHERE nick='bitbonsai'").get() as { account_id: string }).account_id;
const addSession = (nick: string, token: string) => db.query("INSERT INTO sessions (token_hash,nick,created_at) VALUES (?,?,?)").run(sessionHash(token), nick, Date.now());
let igorId = "";

beforeEach(() => {
  process.env.EMAIL_INVITE_LIMIT = "9";
  sendOverride = null;
  signalSend = null;
  messages.length = 0;
  provisionedChannels.length = 0;
  db.query("DELETE FROM sessions").run();
  db.query("DELETE FROM invites").run();
  db.query("DELETE FROM conversation_operations").run();
  db.query("DELETE FROM email_invite_quota").run();
  db.query("DELETE FROM closed_direct_conversations").run();
  db.query("DELETE FROM direct_conversations").run();
  db.query("DELETE FROM channel_members").run();
  db.query("DELETE FROM channels WHERE channel LIKE '#g-%'").run();
  db.query("DELETE FROM accounts WHERE nick != 'bitbonsai'").run();
  // Quota checks below need a member sender; admins have no allowance.
  db.query("UPDATE accounts SET role = 'member' WHERE nick = 'bitbonsai'").run();
  db.query("INSERT INTO accounts (nick,email,role,verified_at,created_at) VALUES ('igor','igor@example.com','member',1,1)").run();
  igorId = (db.query("SELECT account_id FROM accounts WHERE nick='igor'").get() as { account_id: string }).account_id;
  addSession("bitbonsai", "owner-session");
  addSession("igor", "igor-session");
});

const { reportLimit } = await import("../src/routes/safety.ts");
const rooms = await import("../src/rooms.ts");
const me = async (token: string) => (await app.request("/auth/me", { headers: auth(token) })).json();

beforeEach(() => {
  db.query("DELETE FROM blocks").run();
  db.query("DELETE FROM reports").run();
  delete process.env.SLIRC_CONTACT_EMAIL;
});

test("a block hides the DM from the blocker and refuses new DMs both ways until unblocked", async () => {
  const direct = rooms.createDirectConversation("bitbonsai", "igor", "bitbonsai");
  const block = await app.request("/api/blocks/igor", { method: "PUT", headers: auth("owner-session") });
  expect(block.status).toBe(200);
  expect(await block.json()).toEqual({ blocked: ["igor"] });

  const blocker = await me("owner-session");
  expect(blocker.blocked).toEqual(["igor"]);
  expect(blocker.directs).toEqual([]);
  expect(blocker.channels).not.toContain(direct.channel);
  // The other side keeps the conversation.
  expect((await me("igor-session")).directs).toEqual([{ channel: direct.channel, nick: "bitbonsai" }]);

  const fromBlocked = await app.request("/api/dms/bitbonsai", { method: "POST", headers: auth("igor-session") });
  expect(fromBlocked.status).toBe(403);
  expect((await fromBlocked.json()).error).toBe("You can't message this person.");
  expect((await app.request("/api/dms/igor", { method: "POST", headers: auth("owner-session") })).status).toBe(403);

  const unblock = await app.request("/api/blocks/igor", { method: "DELETE", headers: auth("owner-session") });
  expect(await unblock.json()).toEqual({ blocked: [] });
  expect((await me("owner-session")).directs).toEqual([{ channel: direct.channel, nick: "igor" }]);
});

test("a blocked person can't start a group DM with the blocker", async () => {
  db.query("INSERT INTO accounts (nick,email,role,verified_at,created_at) VALUES ('mara','mara@example.com','member',1,1)").run();
  addSession("mara", "mara-session");
  const maraId = (db.query("SELECT account_id FROM accounts WHERE nick='mara'").get() as { account_id: string }).account_id;
  rooms.createDirectConversation("igor", "mara", "igor");
  rooms.createDirectConversation("igor", "bitbonsai", "igor");
  await app.request("/api/blocks/igor", { method: "PUT", headers: auth("owner-session") });
  const response = await app.request("/api/conversations", {
    method: "POST", headers: { ...auth("igor-session"), "Idempotency-Key": "group-with-a-blocker-0001" },
    body: JSON.stringify({ recipients: [{ accountId: ownerId() }, { accountId: maraId }] }),
  });
  expect(response.status).toBe(403);
  expect(provisionedChannels.filter((channel) => channel.startsWith("#g-"))).toEqual([]);
});

test("a report is stored and mailed to the admins and the contact address", async () => {
  db.query("UPDATE accounts SET role = 'admin', verified_at = COALESCE(verified_at, 1) WHERE nick = 'bitbonsai'").run();
  process.env.SLIRC_CONTACT_EMAIL = "safety@example.test";
  const response = await app.request("/api/reports", {
    method: "POST", headers: auth("igor-session"),
    body: JSON.stringify({ nick: "bitbonsai", channel: "#secret-elsewhere", msgid: "m1", text: "hello", reason: "Spam" }),
  });
  expect(response.status).toBe(201);
  const row = db.query("SELECT reporter_id, reported_id, channel, msgid, excerpt, reason FROM reports").get() as Record<string, unknown>;
  // A channel the reporter can't read is dropped with its message, never trusted.
  expect(row).toEqual({ reporter_id: igorId, reported_id: ownerId(), channel: null, msgid: null, excerpt: null, reason: "Spam" });
  expect(messages.length).toBe(1);
  const admin = (db.query("SELECT email FROM accounts WHERE nick='bitbonsai'").get() as { email: string }).email;
  expect(messages[0].to).toEqual([admin, "safety@example.test"]);
  expect(messages[0].subject).toContain("igor reported bitbonsai");
  expect(messages[0].text).toContain("Reason: Spam");
});

test("reports are limited per account and need a real person", async () => {
  expect((await app.request("/api/reports", { method: "POST", headers: auth("igor-session"), body: JSON.stringify({ nick: "igor" }) })).status).toBe(404);
  expect((await app.request("/api/reports", { method: "POST", headers: auth("igor-session"), body: JSON.stringify({ nick: "nobody-here" }) })).status).toBe(404);
  for (let i = 0; i < 10; i++) reportLimit.check(igorId);
  expect((await app.request("/api/reports", { method: "POST", headers: auth("igor-session"), body: JSON.stringify({ nick: "bitbonsai" }) })).status).toBe(429);
});

test("/auth/me sends the contact address only when it is set", async () => {
  expect((await me("igor-session")).contactEmail).toBeNull();
  process.env.SLIRC_CONTACT_EMAIL = "safety@example.test";
  expect((await me("igor-session")).contactEmail).toBe("safety@example.test");
});
