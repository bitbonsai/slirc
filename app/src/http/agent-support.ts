import { authenticateBinding, type Binding, validLease, agentAudience } from "../agent-session.ts";
import { db } from "../db.ts";
import { disconnectAgentTransport, evictAgentRoomForNick } from "../agent-session-transport.ts";
import { removeAgentAccount } from "../agent-accounts.ts";
import { accountIrcPassword } from "../irc-key.ts";
import { publish, channelsChanged } from "../live.ts";
import { channelInfo } from "../rooms.ts";
import { revokeChannelAccess } from "../grants.ts";

const agentsEnabled = process.env.SLIRC_AGENTS_ENABLED !== "false";

export const agentSessionCapabilities = {
  enabled: agentsEnabled,
  reason: agentsEnabled ? "" : "Agents are off on this instance.",
};

export const AGENT_POLL_MAX_WAIT_S = 25;

export const AGENT_SSE_KEEPALIVE_MS = Number(process.env.AGENT_SSE_KEEPALIVE_MS) || 15_000;

export const bindingForRequest = (c: any) => authenticateBinding(c.req.header("Authorization")?.match(/^Bearer ([A-Za-z0-9_-]+)$/)?.[1]);

export const leaseForRequest = (c: any, binding: Binding) => {
  const lease = c.req.header("X-Slirc-Agent-Lease") || "";
  return validLease(binding, lease) ? lease : null;
};

function revokeAgentBindings(where: string, value: string): void {
  const rows = db.query(`SELECT id FROM agent_session_bindings WHERE ${where} AND status <> 'revoked'`).all(value) as { id: string }[];
  for (const binding of rows) {
    db.query("UPDATE agent_session_bindings SET status='revoked',lease_id=NULL,lease_nonce=NULL,lease_expires_at=NULL WHERE id=?").run(binding.id);
    disconnectAgentTransport(binding.id);
  }
}

export async function removeAgent(nick: string): Promise<void> {
  const agent = db.query("SELECT nick, account_id, irc_password_gen, owner FROM accounts WHERE nick = ? COLLATE NOCASE AND kind = 'agent'").get(nick) as
    { nick: string; account_id: string; irc_password_gen: number | null; owner: string | null } | null;
  if (!agent) return;

  const audience = agentAudience(agent.nick, agent.owner ?? "");
  revokeAgentBindings("nick = ? COLLATE NOCASE", agent.nick);
  const channels = (db.query("SELECT channel FROM channel_members WHERE nick = ?").all(agent.nick) as { channel: string }[]).map((row) => row.channel);
  await removeAgentAccount(agent.nick, accountIrcPassword(agent), channels);
  for (const person of audience) publish(person, "agent-removed", { nick: agent.nick });
}

export async function removeAgentsOwnedBy(owner: string, ownerAccountId: string | undefined): Promise<void> {
  if (ownerAccountId) revokeAgentBindings("owner_account_id = ?", ownerAccountId);
  const agents = db.query("SELECT nick FROM accounts WHERE kind = 'agent' AND owner = ? COLLATE NOCASE").all(owner) as { nick: string }[];
  for (const agent of agents) await removeAgent(agent.nick);
}

export async function removeOwnerAgentsFromChannel(owner: string, channel: string): Promise<void> {

  if (channelInfo(channel)?.visibility === "direct") return;
  const agents = db.query("SELECT nick FROM accounts WHERE kind = 'agent' AND owner = ? COLLATE NOCASE").all(owner) as { nick: string }[];
  for (const { nick } of agents) {
    if (!db.query("SELECT 1 FROM channel_members WHERE channel = ? AND nick = ?").get(channel, nick)) continue;
    db.query("DELETE FROM channel_members WHERE channel = ? AND nick = ?").run(channel, nick);
    evictAgentRoomForNick(nick, channel);
    channelsChanged(channel, [nick], false);
    if (channelInfo(channel)?.visibility === "secret") await revokeChannelAccess(channel, nick).catch((error) => console.error(`agent revoke failed for ${nick} in ${channel}:`, error));
  }
}
