export const SERVICE_NICK = "slirc";
export const HELPER_NICKS = ["help", "remind", "poll"] as const;

export const RETIRED_HELPER_NICKS: readonly string[] = ["welcome", "links"];

export const UPDATES_NICK = "updates";

export const HOOK_NICK = "hook";
export const SERVICE_BOT_NICKS: readonly string[] = [SERVICE_NICK, ...HELPER_NICKS, ...RETIRED_HELPER_NICKS, UPDATES_NICK, HOOK_NICK];
