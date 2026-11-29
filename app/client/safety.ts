import { foldIdentifier, type Message } from "@client/model.ts";
import { type ClientState } from "@client/client-state.ts";

type ReportTarget = { nick: string; name: string; message: Message | null; channel: string };

// Report and block, for the person on the receiving end. Blocks live on the server per account;
// this keeps the list /auth/me sent, folds a blocked person's messages for this member only, and
// drops their DM from the list. A report goes to the workspace admins.
export function createSafety(reactive: <T extends object>(value: T) => T, { core, channelFor = () => "" }: {
  core: Pick<ClientState, "account" | "directs">;
  // The wire name of the conversation a message belongs to, so the report says where it was.
  channelFor?: (message: Message) => string;
}) {
  const local = reactive({
    blocked: [] as string[],
    contactEmail: "",
    // Message ids this member chose to see anyway. Per page load, on purpose.
    revealed: {} as Record<string, boolean>,
    blockBusy: false,
    blockError: "",
    report: null as ReportTarget | null,
    reason: "",
    reportBusy: false,
    reportError: "",
    reportSent: false,
  });

  function apply(me: { blocked?: unknown; contactEmail?: unknown } | null): void {
    local.blocked = Array.isArray(me?.blocked) ? me.blocked.filter((nick): nick is string => typeof nick === "string") : [];
    local.contactEmail = typeof me?.contactEmail === "string" ? me.contactEmail : "";
  }

  function isMe(nick: string): boolean {
    return !!nick && foldIdentifier(nick) === foldIdentifier(core.account);
  }

  function isBlocked(nick: string | undefined): boolean {
    if (!nick) return false;
    const key = foldIdentifier(nick);
    return local.blocked.some((item) => foldIdentifier(item) === key);
  }

  function authorOf(message: Message): string {
    return message.authorAccount || message.authorNick;
  }

  function hides(message: Message | undefined): boolean {
    return !!message && !local.revealed[message.id] && (isBlocked(message.authorAccount) || isBlocked(message.authorNick));
  }

  function reveal(message: Message): void {
    local.revealed = { ...local.revealed, [message.id]: true };
  }

  function canReport(message: Message | undefined): boolean {
    return !!message?.serverId && !isMe(authorOf(message));
  }

  async function setBlock(nick: string, blocked: boolean): Promise<void> {
    if (!nick || isMe(nick) || local.blockBusy) return;
    local.blockBusy = true; local.blockError = "";
    try {
      const response = await fetch(`/api/blocks/${encodeURIComponent(nick)}`, { method: blocked ? "PUT" : "DELETE", credentials: "same-origin" });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error || "Could not save that. Try again.");
      apply({ blocked: body.blocked, contactEmail: local.contactEmail });
      // Their DM leaves the list now; the next /auth/me keeps it out.
      if (blocked) core.directs = core.directs.filter((item) => foldIdentifier(item.nick) !== foldIdentifier(nick));
    } catch (error) {
      local.blockError = error instanceof Error ? error.message : "Could not save that. Try again.";
    } finally {
      local.blockBusy = false;
    }
  }

  function openReport(nick: string, name = nick, message: Message | null = null): void {
    if (!nick || isMe(nick)) return;
    local.report = { nick, name, message, channel: message ? channelFor(message) : "" };
    local.reason = ""; local.reportError = ""; local.reportSent = false;
  }

  function closeReport(): void {
    if (local.reportBusy) return;
    local.report = null;
  }

  async function sendReport(): Promise<void> {
    const target = local.report;
    if (!target || local.reportBusy) return;
    local.reportBusy = true; local.reportError = "";
    try {
      const response = await fetch("/api/reports", {
        method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ nick: target.nick, reason: local.reason, channel: target.channel || undefined,
          msgid: target.message?.serverId || undefined, text: target.message?.text || undefined }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error || "Could not send the report. Try again.");
      local.reportSent = true;
    } catch (error) {
      local.reportError = error instanceof Error ? error.message : "Could not send the report. Try again.";
    } finally {
      local.reportBusy = false;
    }
  }

  return Object.assign(local, {
    apply, isBlocked, hides, reveal, canReport,
    block: (nick: string) => setBlock(nick, true),
    unblock: (nick: string) => setBlock(nick, false),
    openReport, closeReport, sendReport,
  });
}
