// First-party service nicks: the instance service account and the helper bots. The one list for
// client presence, server helper bots and the always-on opt-out in grants.ts.
export const SERVICE_NICK = "slirc";
export const HELPER_NICKS = ["help", "remind", "poll"] as const;
// Retired helpers kept out of active lists, still recognized as service bots for older history.
// links collected the library inside the app; that is its own service now.
export const RETIRED_HELPER_NICKS: readonly string[] = ["welcome", "links"];
// Posts the note about what changed after a deploy (src/update-notes.ts); not a running helper.
export const UPDATES_NICK = "updates";
// Posts incoming webhook messages (src/webhooks.ts), each prefixed with its webhook's label.
export const HOOK_NICK = "hook";
export const SERVICE_BOT_NICKS: readonly string[] = [SERVICE_NICK, ...HELPER_NICKS, ...RETIRED_HELPER_NICKS, UPDATES_NICK, HOOK_NICK];
