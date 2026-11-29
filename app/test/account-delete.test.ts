// Deleting your own account (App Store 5.1.1(v)). A verified person signs out everywhere, leaves
// every channel, loses their Ergo account and has their profile, notes, devices and agents erased.
// The account row stays as a stub without an email, so the nick is never reused and messages keep it.
import "./fixture.ts";

import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync, existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { beforeEach, expect, mock, test } from "bun:test";

const ircRemovals: { nick: string; channels: string[]; reason?: string }[] = [];
mock.module("../src/grants.ts", () => {
  const noop = async () => {};
  return {
    operClient: noop, readPrivateChannelMode: async () => ({ secret: true, inviteOnly: true }), readDirectChannelReady: async () => true,
    serviceCommand: noop, setAlwaysOn: noop, transferChannel: noop, allowChannelAccess: noop,
    grantChannelAccess: noop, createChannel: noop, setChannelMode: noop, setChannelTopic: noop,
    revokeChannelAccess: noop, createDirectChannel: noop, createThreadChannel: noop,
    NotAuthorizedError: class NotAuthorizedError extends Error {}, redactMessage: noop,
    kickChannelMember: noop, makeChannelSecret: noop, makeThreadChannelsSecret: noop, removeFromThreadChannels: noop, makeChannelOpen: noop, clearChannelAccess: noop,
    unregisterChannel: noop, purgeChannelHistory: noop, renameChannel: noop, grantChannelOps: noop,
    removeMemberFromIrc: async (nick: string, channels: string[], reason?: string) => { ircRemovals.push({ nick, channels, reason }); return { suspended: true }; },
  };
});
let certificatesFail = false;
mock.module("../src/irc-certificates.ts", () => ({
  addCertificate: async () => {},
  normalizeCertificateFingerprint: (value: string) => value,
  listCertificates: async () => { if (certificatesFail) throw new Error("NickServ CERT failed: Try again later"); return []; },
  removeCertificate: async () => {},
}));

process.chdir(new URL("..", import.meta.url).pathname);
const { db } = await import("../src/db.ts");
const accounts = await import("../src/accounts.ts");
const { setAgentIrcClientFactoryForTests } = await import("../src/agent-accounts.ts");
const { app } = await import("../src/server.ts");

// No oper password in tests, so Ergo removal logs in as the person. Record who it tried.
const ergoLogins: string[] = [];
setAgentIrcClientFactoryForTests((options) => ({
  connect: async () => { ergoLogins.push(String(options.saslUser)); throw new Error("SASL login failed"); },
  send: () => {}, waitFor: async () => ({}) as never, quit: () => {},
}) as never);

const ORIGIN = "https://app.example.test";
const sha = (value: string) => createHash("sha256").update(value).digest("hex");
const headers = (token: string, extra: Record<string, string> = { "X-Slirc-Account": "1" }) =>
  ({ Cookie: `slirc_session=${token}`, "Content-Type": "application/json", Origin: ORIGIN, ...extra });
const deleteMe = (token: string, extra?: Record<string, string>) => app.request("/api/me", { method: "DELETE", headers: headers(token, extra), body: "{}" });
const addSession = (nick: string, token: string) => db.query("INSERT INTO sessions (token_hash, nick, created_at) VALUES (?, ?, ?)").run(sha(token), nick, Date.now());
const addHuman = (nick: string, role = "member") =>
  db.query("INSERT INTO accounts (nick, email, role, verified_at, created_at) VALUES (?, ?, ?, 1, 1)").run(nick, `${nick}@example.com`, role);
const count = (sql: string, ...params: string[]) => (db.query(`SELECT COUNT(*) AS n FROM ${sql}`).get(...params) as { n: number }).n;
const avatarRoot = mkdtempSync(`${tmpdir()}/slirc-avatar-`);
let avatarPath = "";

beforeEach(() => {
  ircRemovals.length = 0;
  ergoLogins.length = 0;
  certificatesFail = false;
  db.exec("DELETE FROM sessions; DELETE FROM magic_links; DELETE FROM channel_members; DELETE FROM channels; DELETE FROM subscriptions; DELETE FROM native_devices; DELETE FROM notification_prefs; DELETE FROM notes; DELETE FROM irc_devices; DELETE FROM closed_direct_conversations");
  db.exec("DELETE FROM accounts WHERE nick <> 'bitbonsai'");
  db.query("UPDATE accounts SET role = 'admin', verified_at = COALESCE(verified_at, 1), removed_at = NULL WHERE nick = 'bitbonsai'").run();
  addHuman("igor");
  const igorId = (db.query("SELECT account_id FROM accounts WHERE nick = 'igor'").get() as { account_id: string }).account_id;
  mkdirSync(avatarRoot, { recursive: true });
  avatarPath = `${avatarRoot}/igor.webp`;
  writeFileSync(avatarPath, "photo");
  db.query("INSERT INTO profiles (account, full_name, about, avatar_path, avatar_mime) VALUES ('igor', 'Igor Test', 'hi', ?, 'image/webp') ON CONFLICT(account) DO UPDATE SET full_name = excluded.full_name, avatar_path = excluded.avatar_path").run(avatarPath);
  db.query("INSERT INTO channels (channel, owner, visibility, created_at) VALUES ('#guild', 'bitbonsai', 'secret', 1)").run();
  db.query("INSERT INTO channel_members (channel, nick) VALUES ('#guild', 'bitbonsai'), ('#guild', 'igor')").run();
  db.query("INSERT INTO subscriptions (endpoint, nick, p256dh, auth, updated_at) VALUES ('https://push.example/igor', 'igor', 'k', 'a', 1)").run();
  db.query("INSERT INTO native_devices (token, nick, environment, updated_at) VALUES ('apns-igor', 'igor', 'production', 1)").run();
  db.query("INSERT INTO notification_prefs (nick, preference) VALUES ('igor', 'all')").run();
  db.query("INSERT INTO notes (id, account_id, body, created_at, updated_at) VALUES ('n1', ?, 'secret note', 1, 1)").run(igorId);
  db.query("INSERT INTO closed_direct_conversations (account_id, channel) VALUES (?, '#dm-x')").run(igorId);
  db.query("INSERT INTO irc_devices (id, account, label, created_at) VALUES ('d1', 'igor', 'Halloy', 1)").run();
  db.query("INSERT INTO magic_links (token_hash, nick, expires_at, created_at) VALUES ('ml', 'igor', ?, 1)").run(Date.now() + 60_000);
  db.query("INSERT INTO accounts (nick, email, role, kind, owner, verified_at, created_at) VALUES ('igorbot', 'igorbot@agents.invalid', 'member', 'agent', 'igor', 1, 1)").run();
  addSession("bitbonsai", "admin-token");
  addSession("igor", "igor-phone");
  addSession("igor", "igor-laptop");
});

test("a person deletes their account: signed out everywhere, data erased, Ergo account gone, nick kept", async () => {
  const response = await deleteMe("igor-phone");
  expect(response.status).toBe(204);
  expect(response.headers.get("set-cookie") || "").toContain("slirc_session=;");
  expect(ircRemovals).toHaveLength(1);
  expect(ircRemovals[0]!.nick).toBe("igor");
  expect(ircRemovals[0]!.reason).toBe("Account deleted");
  expect(ircRemovals[0]!.channels).toEqual(expect.arrayContaining(["#guild", "#help", "#support"]));
  // The agent and then the person's own Ergo account were unregistered.
  expect(ergoLogins).toEqual(["igorbot", "igor"]);
  expect(db.query("SELECT 1 FROM accounts WHERE nick = 'igorbot'").get()).toBeNull();
  for (const table of ["sessions WHERE nick = 'igor'", "magic_links WHERE nick = 'igor'", "channel_members WHERE nick = 'igor'", "subscriptions WHERE nick = 'igor'",
    "native_devices WHERE nick = 'igor'", "notification_prefs WHERE nick = 'igor'", "profiles WHERE account = 'igor'", "irc_devices WHERE account = 'igor'", "notes", "closed_direct_conversations"]) {
    expect([table, count(table)]).toEqual([table, 0]);
  }
  expect(existsSync(avatarPath)).toBe(false);
  // The stub keeps the nick and nothing else that names the person.
  const row = db.query("SELECT email, removed_at, verified_at FROM accounts WHERE nick = 'igor'").get() as { email: string; removed_at: number | null; verified_at: number | null };
  expect(row.email).not.toContain("igor@example.com");
  expect(row.email).toEndWith("@deleted.invalid");
  expect(row.removed_at).toBeGreaterThan(0);
  expect(row.verified_at).toBeNull();
  expect(accounts.accountByNick("igor")).toBeNull();
  // The other device is signed out too.
  const me = await (await app.request("/auth/me", { headers: { Cookie: "slirc_session=igor-laptop" } })).json();
  expect(me.authenticated).toBe(false);
  // The email is free to join again as a new account.
  expect(accounts.isRemovedEmail("igor@example.com")).toBe(false);
});

test("the last admin can't delete their account until another admin exists", async () => {
  const refused = await deleteMe("admin-token");
  expect(refused.status).toBe(409);
  expect((await refused.json()).error).toContain("only admin");
  expect(ircRemovals).toEqual([]);
  expect(accounts.accountByNick("bitbonsai")).not.toBeNull();
  addHuman("ada", "admin");
  expect((await deleteMe("admin-token")).status).toBe(204);
  expect(accounts.accountByNick("bitbonsai")).toBeNull();
});

test("agents, signed-out callers and cross-site requests can't delete", async () => {
  addSession("igorbot", "agent-token");
  expect((await deleteMe("agent-token")).status).toBe(403);
  expect((await deleteMe("nobody")).status).toBe(401);
  expect((await deleteMe("igor-phone", {})).status).toBe(403);
  expect((await app.request("/api/me", { method: "DELETE", headers: { ...headers("igor-phone"), Origin: "https://evil.example" }, body: "{}" })).status).toBe(403);
  expect(ircRemovals).toEqual([]);
  expect(accounts.accountByNick("igor")).not.toBeNull();
  expect(accounts.accountByNick("igorbot")).not.toBeNull();
});

test("an IRC failure leaves the person signed in so they can try again", async () => {
  certificatesFail = true;
  const failed = await deleteMe("igor-phone");
  expect(failed.status).toBe(500);
  expect(await failed.json()).toEqual({ error: "NickServ CERT failed: Try again later" });
  expect(accounts.accountByNick("igor")).not.toBeNull();
  expect(count("sessions WHERE nick = 'igor'")).toBe(2);
  certificatesFail = false;
  expect((await deleteMe("igor-phone")).status).toBe(204);
  expect(accounts.accountByNick("igor")).toBeNull();
});
