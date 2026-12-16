import { randomBytes } from "node:crypto";
import { ergoOperUser } from "./config.ts";
import { SERVICE_BOT_NICKS } from "../shared/service-bots.ts";
import { foldIdentifier as fold } from "../shared/fold.ts";
import { IrcClient, type ParsedMessage } from "./irc.ts";
import { clearChannelHistory, deleteHistoryMsgid, joinHistoryChannel, validHistoryChannel, type ChannelHistoryResult } from "./history.ts";

const host = () => process.env.ERGO_HOST || "127.0.0.1";
const port = () => Number(process.env.ERGO_PORT || 6667);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const NAMES_TIMEOUT_MS = 2_500;
const NAMES_BURST_TIMEOUT_MS = 8_000;
const serviceNick = ergoOperUser;

function operPassword(): string {
  const password = process.env.ERGO_OPER_PASS;
  if (!password) throw new Error("ERGO_OPER_PASS required");
  return password;
}

const SERVICE_ACCOUNTS = SERVICE_BOT_NICKS;
let serviceAccountsOptedOut = false;

export function resetServiceAccountsOptOutForTests(): void {
  serviceAccountsOptedOut = false;
}

export async function operClient(capabilities?: string[], timeoutMs = NAMES_BURST_TIMEOUT_MS): Promise<IrcClient> {
  const deadline = performance.now() + timeoutMs;
  const user = serviceNick();
  const password = operPassword();
  const nick = `${user.slice(0, 20)}-${randomBytes(3).toString("hex")}`;
  const client = new IrcClient({ host: host(), port: port(), nick, realname: "Slirc app", saslUser: user, saslPass: password, capabilities });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await client.connect(Math.max(0, deadline - performance.now()));
    let failure = "";
    const reply = client.waitFor((message) => {
      if (message.command === "381") return true;
      if (message.command === "464" || message.command === "491") {
        failure = message.params.at(-1) || message.command;
        return true;
      }
      return false;
    });

    client.send("NS SET ALWAYS-ON false");
    client.send(`OPER ${user} ${password}`);
    const result = await Promise.race([
      reply.then(() => !failure),
      new Promise<false>((resolve) => {
        timer = setTimeout(() => resolve(false), Math.max(0, Math.min(2_500, deadline - performance.now())));
      }),
    ]);
    if (!result) throw new Error(`OPER failed: ${failure || "no reply from Ergo"}`);
    if (!serviceAccountsOptedOut) {
      serviceAccountsOptedOut = true;
      for (const nick of SERVICE_ACCOUNTS) client.send(`NS SASET ${nick} ALWAYS-ON false`);
    }
    return client;
  } catch (error) {
    client.disconnect();
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

async function release(client: IrcClient): Promise<void> {
  try {
    const token = `flush-${randomBytes(3).toString("hex")}`;
    const pong = client.waitFor((message) => message.command === "PONG" && message.params.at(-1) === token);
    client.send(`PING ${token}`);
    await Promise.race([pong, sleep(2_500)]);
  } catch {}
  client.quit();
}

const serviceError = /\b(?:cannot|can't|could not|does not|failed|invalid|insufficient|not logged|no such|unknown|error)\b/i;

const persistent = () => process.env.OPER_PERSISTENT !== "0";
type Session = { client: IrcClient; joined: Set<string>; opped: Set<string>; alive: boolean };
let session: Session | null = null;
let queue: Promise<unknown> = Promise.resolve();

async function openSession(): Promise<Session> {
  if (session?.alive) return session;
  const user = serviceNick();
  const password = operPassword();
  const state: Session = { client: null as unknown as IrcClient, joined: new Set(), opped: new Set(), alive: false };
  const client = new IrcClient({

    host: host(), port: port(), nick: `${user.slice(0, 24)}-${randomBytes(3).toString("hex")}`, realname: "Slirc app", saslUser: user, saslPass: password,
    onClose: () => { state.alive = false; if (session === state) session = null; },
  });
  state.client = client;
  await client.connect();
  let failure = "";
  const reply = client.waitFor((message) => {
    if (message.command === "381") return true;
    if (message.command === "464" || message.command === "491") { failure = message.params.at(-1) || message.command; return true; }
    return false;
  });
  client.send(`OPER ${user} ${password}`);
  if (!await Promise.race([reply.then(() => !failure), sleep(2_500).then(() => false)])) {
    client.quit();
    throw new Error(`OPER failed: ${failure || "no reply from Ergo"}`);
  }
  state.alive = true;
  session = state;
  return state;
}

async function withOper<T>(run: (client: IrcClient, join: (channel: string, op?: boolean) => void) => Promise<T>): Promise<T> {
  if (!persistent()) {
    const client = await operClient();
    try {
      return await run(client, (channel, op = true) => {
        client.send(`SAJOIN ${client.nick} ${channel}`);
        if (op) client.send(`SAMODE ${channel} +o ${client.nick}`);
      });
    } finally {
      await release(client);
    }
  }
  const task = queue.then(async () => {
    const current = await openSession();
    const { client } = current;
    const join = (channel: string, op = true) => {
      if (!current.joined.has(channel)) { client.send(`SAJOIN ${client.nick} ${channel}`); current.joined.add(channel); }
      if (op && !current.opped.has(channel)) { client.send(`SAMODE ${channel} +o ${client.nick}`); current.opped.add(channel); }
    };
    try {
      return await run(client, join);
    } finally {

      try {
        const token = `flush-${randomBytes(3).toString("hex")}`;
        const pong = client.waitFor((message) => message.command === "PONG" && message.params.at(-1) === token);
        client.send(`PING ${token}`);
        await Promise.race([pong, sleep(2_500)]);
      } catch {}
    }
  });
  queue = task.catch(() => {});
  return task;
}

function forgetChannel(channel: string): void {
  session?.joined.delete(channel);
  session?.opped.delete(channel);
}

export type PrivateChannelMode = { secret: boolean; inviteOnly: boolean };
export async function readPrivateChannelMode(channel: string, timeoutMs = 2_500): Promise<PrivateChannelMode | null> {
  if (!/^#[a-z0-9][a-z0-9_-]{0,63}$/i.test(channel)) return null;
  const target = channel.toLowerCase();
  let client: IrcClient | null = null;
  try {
    client = await operClient();
    const nick = client.nick.toLowerCase();
    let result: PrivateChannelMode | null = null;
    const reply = client.waitFor((message) => {

      if ((message.params[0] || "").toLowerCase() !== nick) return false;
      if ((message.params[1] || "").toLowerCase() !== target) return false;
      if (message.command === "324") {
        const flags = message.params[2] || "";
        result = { secret: flags.includes("s"), inviteOnly: flags.includes("i") };
        return true;
      }
      if (message.command === "403") { result = null; return true; }
      return false;
    });
    client.send(`MODE ${channel}`);
    const answered = await Promise.race([reply.then(() => true), sleep(timeoutMs).then(() => false)]);
    return answered ? result : null;
  } catch { return null; }
  finally {
    client?.quit();
  }
}

export async function serviceCommand(client: IrcClient, service: "ChanServ" | "NickServ", command: string, expected: RegExp): Promise<string> {
  let notice = "";
  const reply = client.waitFor((message: ParsedMessage) => {
    if (message.command !== "NOTICE" || message.prefix?.split("!", 1)[0].toLowerCase() !== service.toLowerCase()) return false;
    notice = message.params.at(-1) || "";
    expected.lastIndex = 0;
    return expected.test(notice) || serviceError.test(notice);
  });
  client.send(`PRIVMSG ${service} :${command}`);
  const received = await Promise.race([reply.then(() => true), sleep(2_500).then(() => false)]);
  expected.lastIndex = 0;
  if (!received || !expected.test(notice)) throw new Error(`${service} ${command.split(" ")[0]} failed: ${notice || `no reply from ${service}`}`);
  return notice;
}

export async function setAlwaysOn(nick: string, enabled: boolean): Promise<void> {
  await withOper(async (client) => {

    await serviceCommand(client, "NickServ", `SASET ${nick} ALWAYS-ON ${enabled}`, /\S/);
  });
}

export async function transferChannel(client: IrcClient, channel: string, owner: string): Promise<void> {
  const prompt = await serviceCommand(client, "ChanServ", `TRANSFER ${channel} ${owner}`, /To confirm your channel transfer/i);
  const code = prompt.match(/TRANSFER\s+\S+\s+\S+\s+(\S+)$/i)?.[1];
  if (!code) throw new Error(`ChanServ TRANSFER failed: confirmation code missing`);
  await serviceCommand(client, "ChanServ", `TRANSFER ${channel} ${owner} ${code}`, /Successfully transferred channel/i);
}

export async function allowChannelAccess(channel: string, nick: string): Promise<void> {
  await withOper(async (client) => { client.send(`SAMODE ${channel} +I ${nick}`); });
}

export async function grantChannelOps(channel: string, nicks: readonly string[]): Promise<void> {
  if (!nicks.length) return;
  await withOper(async (client) => {
    for (const nick of nicks) {
      const reply = await serviceCommand(client, "ChanServ", `AMODE ${channel} +o ${nick}`, /persistent mode|no changes|not registered/i);
      if (/not registered/i.test(reply)) throw new Error(reply);
    }
  });
}

export async function grantChannelAccess(channel: string, nick: string): Promise<void> {
  await withOper(async (client, join) => {
    client.send(`SAMODE ${channel} +I ${nick}`);
    join(channel);
    client.send(`INVITE ${nick} ${channel}`);
  });
}

const WHO_TOKEN = "152";
export type Occupant = { nick: string; account: string };
export async function channelOccupants(client: IrcClient, channel: string, timeoutMs = NAMES_TIMEOUT_MS): Promise<Occupant[]> {
  const self = fold(client.nick);
  const occupants: Occupant[] = [];
  const reply = client.waitFor((message) => {
    if (fold(message.params[0] || "") !== self) return false;
    if (message.command === "354" && message.params[1] === WHO_TOKEN) {
      occupants.push({ nick: message.params[2] || "", account: fold(message.params[3] || "0") });
      return false;
    }
    return message.command === "315" && fold(message.params[1] || "") === fold(channel);
  });
  client.send(`WHO ${channel} %tna,${WHO_TOKEN}`);
  if (!await Promise.race([reply.then(() => true), sleep(timeoutMs).then(() => false)])) {
    throw new Error(`WHO for ${channel} got no reply`);
  }
  return occupants;
}

const appAccounts = () => new Set([ergoOperUser().toLowerCase(), "slirc"]);

export async function createChannel(channel: string, owner: string, visibility: "workspace" | "secret", options: { adopt?: boolean } = {}): Promise<void> {
  const modes = visibility === "secret" ? "+si-Rt" : "+R-sit";
  await withOper(async (client, join) => {
    if (options.adopt) {
      join(channel);
      await serviceCommand(client, "ChanServ", `REGISTER ${channel}`, /successfully registered|already registered/i);
      await transferChannel(client, channel, owner);
      client.send(`SAMODE ${channel} ${modes}`);
      client.send(`SAMODE ${channel} +I slirc`);
      return;
    }
    const app = appAccounts();
    if ((await channelOccupants(client, channel)).some((occupant) => !app.has(occupant.account))) {
      throw new Error(`channel ${channel} already has members; refusing to take it over`);
    }
    join(channel);
    try {
      const notice = await serviceCommand(client, "ChanServ", `REGISTER ${channel}`, /successfully registered|already registered/i);
      if (/already registered/i.test(notice)) throw new Error(`channel ${channel} is already registered; refusing to adopt it`);
      client.send(`SAMODE ${channel} ${modes}`);
      client.send(`SAMODE ${channel} +I slirc`);
      for (const occupant of await channelOccupants(client, channel, NAMES_BURST_TIMEOUT_MS)) {
        if (!app.has(occupant.account)) client.send(`KICK ${channel} ${occupant.nick} :Private conversation`);
      }
      await transferChannel(client, channel, owner);
    } catch (error) {
      client.send(`PART ${channel}`);
      forgetChannel(channel);
      throw error;
    }
  });
}

export async function setChannelMode(channel: string, mode: string): Promise<void> {
  await withOper(async (client) => { client.send(`SAMODE ${channel} ${mode}`); });
}

export async function setChannelTopic(channel: string, topic: string): Promise<void> {
  await withOper(async (client, join) => {
    join(channel, false);

    client.send(`SAMODE ${channel} -t`);
    client.send(`TOPIC ${channel} :${topic}`);
  });
}

export async function revokeChannelAccess(channel: string, nick: string): Promise<void> {
  await withOper(async (client) => { client.send(`SAMODE ${channel} -I ${nick}`); });
}

export async function createDirectChannel(channel: string, owner: string, members: string[]): Promise<void> {
  if (await readDirectChannelReady(channel, members)) return;
  await createChannel(channel, owner, "secret");
  await makeChannelSecret(channel, members);
  if (!await readDirectChannelReady(channel, members)) throw new Error(`DM ${channel} provisioning was not confirmed`);
}

export async function readDirectChannelReady(channel: string, members: string[], timeoutMs = NAMES_BURST_TIMEOUT_MS): Promise<boolean> {

  const deadline = performance.now() + timeoutMs;
  if (!/^#[a-z0-9][a-z0-9_-]{0,63}$/i.test(channel)) return false;
  const target = fold(channel);
  let client: IrcClient | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    client = await operClient(undefined, Math.max(0, deadline - performance.now()));
    const recipient = fold(client.nick);
    const token = `dm-proof-${randomBytes(8).toString("hex")}`;
    let privateMode = false, listComplete = false, registered = false, founder = "", whoComplete = false;
    const masks = new Set<string>();
    const accounts = new Set<string>();
    const reply = client.waitFor((message) => {
      if (message.command === "PONG" && message.params.at(-1) === token) return true;
      if (fold(message.params[0] || "") !== recipient) return false;
      if (fold(message.params[1] || "") === target) {
        if (message.command === "324") {
          const modes = message.params[2] || "";
          privateMode = modes.startsWith("+") && modes.includes("s") && modes.includes("i");
        } else if (message.command === "346") masks.add(fold(message.params[2] || ""));
        else if (message.command === "347") listComplete = true;
        else if (message.command === "315") whoComplete = true;
      }
      if (message.command === "354" && message.params[1] === WHO_TOKEN) accounts.add(fold(message.params[3] || "0"));
      if (message.command === "NOTICE" && fold(message.prefix?.split("!", 1)[0] || "") === "chanserv") {
        const notice = fold(message.params.at(-1) || "");
        if (notice === `channel ${target} is registered`) registered = true;
        if (registered && notice.startsWith("founder: ")) founder = notice.slice(9);
      }
      return false;
    });
    client.send(`MODE ${channel}`);
    client.send(`SAMODE ${channel} +I`);
    client.send(`PRIVMSG ChanServ :INFO ${channel}`);
    client.send(`WHO ${channel} %tna,${WHO_TOKEN}`);
    client.send(`PING ${token}`);
    const confirmed = await Promise.race([
      reply.then(() => true),
      new Promise<false>((resolve) => { timer = setTimeout(() => resolve(false), Math.max(0, deadline - performance.now())); }),
    ]);

    const people = new Set(members.map((nick) => fold(nick)));
    const allowedAccounts = new Set([...people, ...appAccounts()]);
    const allowedMasks = new Set([...people, "slirc"].map((nick) => `${nick}!*@*`));
    return confirmed && privateMode && listComplete && registered && whoComplete
      && people.has(founder)
      && [...people].every((member) => masks.has(`${member}!*@*`))
      && [...masks].every((mask) => allowedMasks.has(mask))
      && [...accounts].every((account) => allowedAccounts.has(account));
  } catch { return false; }
  finally {
    clearTimeout(timer);
    client?.disconnect();
  }
}

export class NotAuthorizedError extends Error {}

const MSGID_SAFE = /^[A-Za-z0-9_-]{1,64}$/;

export async function redactMessage(channel: string, msgid: string, clientId?: string, guard?: () => boolean): Promise<"redacted" | "gone"> {
  if (!/^#[a-z0-9][a-z0-9_-]{0,62}$/i.test(channel)) throw new Error("invalid channel");
  if (!MSGID_SAFE.test(msgid)) throw new Error("invalid msgid");
  if (clientId !== undefined && !MSGID_SAFE.test(clientId)) throw new Error("invalid correlation id");
  const user = serviceNick();
  const password = operPassword();
  const nick = `${user.slice(0, 20)}-${randomBytes(3).toString("hex")}`;
  const client = new IrcClient({
    host: host(), port: port(), nick, realname: "Slirc app", saslUser: user, saslPass: password,
    capabilities: ["draft/message-redaction"],
  });
  try {
    await client.connect();
    let failure = "";
    const loggedIn = client.waitFor((m) => {
      if (m.command === "381") return true;
      if (m.command === "464" || m.command === "491") { failure = m.params.at(-1) || m.command; return true; }
      return false;
    });

    client.send("NS SET ALWAYS-ON false");
    client.send(`OPER ${user} ${password}`);
    if (!await Promise.race([loggedIn.then(() => !failure), sleep(2_500).then(() => false)])) {
      throw new Error(`OPER failed: ${failure || "no reply from Ergo"}`);
    }

    let exists: boolean | undefined;
    const probe = client.waitFor((m) => {
      const target = (m.params[1] || "").toLowerCase();
      if (target !== channel.toLowerCase()) return false;
      if (m.command === "324") { exists = true; return true; }
      if (m.command === "403") { exists = false; return true; }
      return false;
    });
    client.send(`MODE ${channel}`);
    if (!await Promise.race([probe.then(() => true), sleep(2_500).then(() => false)])) {
      throw new Error(`could not confirm channel ${channel} exists`);
    }
    if (!exists) throw new Error(`channel ${channel} does not exist`);

    const joined = client.waitFor((m) => m.command === "JOIN" && (m.params[0] || "").toLowerCase() === channel.toLowerCase());
    client.send(`SAJOIN ${client.nick} ${channel}`);
    client.send(`SAMODE ${channel} +o ${client.nick}`);
    if (!await Promise.race([joined.then(() => true), sleep(2_500).then(() => false)])) {
      throw new Error(`could not join ${channel} for moderation`);
    }

    if (guard && !guard()) throw new NotAuthorizedError("moderation access changed");

    let ack = false;
    let gone = false;
    const confirmed = client.waitFor((m) => {
      if (m.command === "REDACT" && (m.params[0] || "").toLowerCase() === channel.toLowerCase() && m.params[1] === msgid) {
        ack = true;
        return true;
      }
      if (m.command === "FAIL" && (m.params[0] || "").toUpperCase() === "REDACT" && (m.params[2] || "").toLowerCase() === channel.toLowerCase()) {
        gone = m.params[1] === "UNKNOWN_MSGID" && m.params[3] === msgid;
        failure = m.params.slice(1).join(" ") || "REDACT failed";
        return true;
      }
      return false;
    });
    const timeout = Number(process.env.REDACT_TIMEOUT_MS || 5_000);
    client.send(`${clientId ? `@+slirc/cid=${clientId} ` : ""}REDACT ${channel} ${msgid}`);
    if (!await Promise.race([confirmed.then(() => true), sleep(timeout).then(() => false)]) || !ack) {
      if (gone) return "gone";
      throw new Error(failure || `REDACT ${channel} ${msgid} was not confirmed`);
    }
    return "redacted";
  } finally {
    client.quit();
  }
}

export async function kickChannelMember(channel: string, nick: string, reason: string): Promise<void> {
  await withOper(async (client, join) => {
    join(channel);
    client.send(`KICK ${channel} ${nick} :${reason}`);
  });
}

export async function removeMemberFromIrc(nick: string, channels: string[], reason = "Removed by an admin"): Promise<{ suspended: boolean }> {
  return withOper(async (client, join) => {
    for (const channel of channels) {
      join(channel);
      client.send(`KICK ${channel} ${nick} :${reason}`);
      client.send(`SAMODE ${channel} -I ${nick}`);
    }
    try {
      await serviceCommand(client, "NickServ", `SUSPEND ADD ${nick} ${reason}`, /successfully suspended/i);
      return { suspended: true };
    } catch (error) {
      console.error(`suspend ${nick}:`, error instanceof Error ? error.message : error);
      return { suspended: false };
    }
  });
}

export async function makeChannelSecret(channel: string, members: string[]): Promise<void> {
  await withOper(async (client) => {
    client.send(`SAMODE ${channel} +si-R`);
    for (const member of members) client.send(`SAMODE ${channel} +I ${member}`);
    client.send(`SAMODE ${channel} +I slirc`);
  });
}

export async function makeChannelOpen(channel: string): Promise<void> {
  await withOper(async (client) => { client.send(`SAMODE ${channel} +R-si`); });
}

export async function clearChannelAccess(channel: string): Promise<void> {
  await withOper(async (client) => {
    await serviceCommand(client, "ChanServ", `CLEAR ${channel} ACCESS`, /Successfully reset channel access/i);
  });
}

export async function unregisterChannel(channel: string): Promise<void> {
  const members = new Set<string>();
  await withOper(async (client, join) => {
    join(channel, false);
    client.send(`SAMODE ${channel} +q ${client.nick}`);
    const names = client.waitFor((message) => {
      if (message.command === "353") for (const nick of (message.params.at(-1) || "").split(" ")) members.add(nick.replace(/^[~&@%+]+/, ""));
      return message.command === "366";
    });
    client.send(`NAMES ${channel}`);
    if (!await Promise.race([names.then(() => true), sleep(2_500).then(() => false)])) throw new Error(`NAMES failed for ${channel}`);
    client.send(`SAMODE ${channel} +msi`);
    const prompt = await serviceCommand(client, "ChanServ", `UNREGISTER ${channel}`, /CS UNREGISTER|not registered/i);
    if (!/not registered/i.test(prompt)) {
      const code = prompt.match(/UNREGISTER\s+\S+\s+(\S+)$/i)?.[1];
      if (!code) throw new Error("ChanServ UNREGISTER failed: confirmation code missing");
      await serviceCommand(client, "ChanServ", `UNREGISTER ${channel} ${code}`, /is now unregistered/i);
    }
    for (const nick of members) if (nick && nick !== client.nick) client.send(`KICK ${channel} ${nick} :Channel deleted`);
    client.send(`PART ${channel}`);
    forgetChannel(channel);
  });
}

export async function purgeChannelHistory(channel: string): Promise<ChannelHistoryResult> {
  const failedResult: ChannelHistoryResult = { channel, scanned: 0, deleted: 0, failed: 0, skipped: 0, partial: true };
  if (!validHistoryChannel(channel)) { console.error(`history purge skipped for invalid channel ${JSON.stringify(channel)}`); return failedResult; }
  let client: IrcClient | null = null;
  try {
    client = await operClient(["draft/chathistory", "batch", "message-tags", "server-time", "echo-message", "draft/event-playback"]);
    const joined = await joinHistoryChannel(client, channel);
    const result = await clearChannelHistory(client, channel, { deadlineMs: 15_000 });
    if (!joined) result.partial = true;

    let partMsgid = "";
    const self = client.nick.toLowerCase();
    const target = channel.toLowerCase();
    const parted = client.waitFor((m) => {
      if (m.command !== "PART" || (m.params[0] || "").toLowerCase() !== target) return false;
      if ((m.prefix?.split("!")[0] || "").toLowerCase() !== self) return false;
      partMsgid = m.tags.msgid || "";
      return true;
    });
    client.send(`PART ${channel}`);
    await Promise.race([parted, sleep(2_000)]);
    if (partMsgid) {
      const reply = await deleteHistoryMsgid(client, channel, partMsgid, 3_000);
      if (reply) result.deleted++;
      else { result.failed++; result.partial = true; }
    }
    if (result.partial || result.failed) console.error(`history purge incomplete for ${channel}: scanned=${result.scanned} deleted=${result.deleted} failed=${result.failed}`);
    return result;
  } catch (error) {
    console.error(`history purge failed for ${channel}:`, error);
    return failedResult;
  } finally {
    client?.quit();
  }
}

export async function renameChannel(from: string, to: string, owner: string, visibility: "workspace" | "secret", members: string[], topic: string): Promise<void> {
  await createChannel(to, owner, visibility);
  for (const nick of members) if (nick !== owner) await grantChannelAccess(to, nick);
  if (topic) await setChannelTopic(to, topic);
  await unregisterChannel(from);
}
