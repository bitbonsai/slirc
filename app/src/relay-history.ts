import { pageHistoryResult } from "./history.ts";
import { IrcClient, type ParsedMessage } from "./irc.ts";
import { relayPassword } from "./slirc-bot.ts";

// Read one page using the relay's existing channel membership, without joining as the agent.
// Callers must authorize the channel before and after the read. Null means an incomplete page.
export async function readRelayHistory(channel: string, before: string, limit: number): Promise<ParsedMessage[] | null> {
  const password = relayPassword();
  if (!password) return null;
  const client = new IrcClient({
    host: process.env.ERGO_HOST || "127.0.0.1", port: Number(process.env.ERGO_PORT || 6667),
    nick: "slirc", realname: "notification relay", saslUser: "slirc", saslPass: password,
    capabilities: ["draft/chathistory", "batch", "message-tags", "server-time", "draft/multiline"],
  });
  try {
    await client.connect();
    const page = await pageHistoryResult(client, channel, before, limit, 5_000, true);
    return page.complete ? page.items : null;
  } catch {
    return null;
  } finally {
    try { client.quit(); } catch {}
  }
}
