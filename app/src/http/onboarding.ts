import { enabledHelpers } from "../config.ts";
import { needsOnboarding, queueOnboarding } from "../onboarding.ts";
import { openDirectConversation } from "../direct.ts";
import { publish } from "../live.ts";

export async function sendOnboarding(nick: string): Promise<boolean> {
  if (!enabledHelpers().includes("help") || !needsOnboarding(nick)) return false;
  try {
    const direct = await openDirectConversation(nick, "help");
    queueOnboarding(nick, direct.channel);
    publish(nick, "direct", { channel: direct.channel });
    return true;
  } catch (error) {
    console.error(`onboarding DM failed for ${nick}:`, error);
    return false;
  }
}
