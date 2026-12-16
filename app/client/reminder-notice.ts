import { type IrcMessage } from "@client/irc.ts";
import { foldIdentifier } from "@client/model.ts";
import { messageLinkLabel } from "@client/navigation.ts";
import { type AuthorizedConversation } from "@client/sync.ts";

export interface StickyNote {
  id: string;
  text: string;
  action: string;
  conversationId: string;

  href?: string;

  icon?: "bell" | "refresh";
}

export interface ReminderNoticeOptions {
  core: { stickies: StickyNote[] };

  onScreen: (conversationId: string) => boolean;

  open: (nick: string) => void;

  openLink: (href: string) => void;

  origin: string;
  helper?: string;
}

export function remindResult(body: { reply?: unknown; open?: unknown }): { open: string } | { note: string } | null {
  if (typeof body.open === "string" && body.open) return { open: body.open };
  return typeof body.reply === "string" ? { note: body.reply } : null;
}

const URL_TOKEN = /https?:\/\/[^\s<>"']+/g;
const TOAST_LENGTH = 60;

export function reminderToast(raw: string, origin: string): { text: string; action: string; href?: string } {
  let href: string | undefined;
  let action = "Open";
  const quoted = raw.startsWith("> ");
  const body = (quoted ? raw.slice(2) : raw).replace(URL_TOKEN, (url) => {
    const label = messageLinkLabel(url, origin);
    if (label) {
      if (!href) { href = url; action = label; }
      return "";
    }
    try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return url; }
  }).replace(/\s+/g, " ").trim();
  const clipped = body.length > TOAST_LENGTH ? `${body.slice(0, TOAST_LENGTH - 1).trimEnd()}…` : body;
  const text = !clipped ? "Reminder" : quoted ? `Reminder: “${clipped}”` : `Reminder: ${clipped}`;
  return { text, action, ...(href ? { href } : {}) };
}

export function createReminderNotice(options: ReminderNoticeOptions) {
  const helper = foldIdentifier(options.helper ?? "remind");
  const seen = new Set<string>();
  const nicks = new Map<string, string>();

  function observe(conversation: AuthorizedConversation, message: IrcMessage): void {
    if (message.command !== "PRIVMSG" || conversation.kind !== "dm") return;
    const account = String(message.tags.account ?? "").trim();
    if (foldIdentifier(account) !== helper) return;
    const id = String(message.tags.msgid ?? "");
    const text = String(message.params[1] ?? "").trim();
    if (!id || !text || seen.has(id)) return;
    seen.add(id);
    if (options.onScreen(conversation.conversationId)) return;
    nicks.set(id, account);

    options.core.stickies = [{ id, ...reminderToast(text, options.origin), conversationId: conversation.conversationId }, ...options.core.stickies];
  }

  function open(id: string): void {
    const item = options.core.stickies.find((entry) => entry.id === id);
    if (!item) return;
    if (item.href) {
      dismiss(id);
      options.openLink(item.href);
      return;
    }
    options.core.stickies = options.core.stickies.filter((entry) => entry.conversationId !== item.conversationId);
    options.open(nicks.get(id) ?? helper);
  }

  function dismiss(id: string): void {
    options.core.stickies = options.core.stickies.filter((entry) => entry.id !== id);
  }

  function dismissAll(): void {
    options.core.stickies = [];
  }

  function viewed(conversationId: string | null): void {
    if (options.core.stickies.some((entry) => entry.conversationId === conversationId)) {
      options.core.stickies = options.core.stickies.filter((entry) => entry.conversationId !== conversationId);
    }
  }

  function reset(): void {
    seen.clear();
    nicks.clear();
    options.core.stickies = [];
  }

  return { observe, open, dismiss, dismissAll, viewed, reset };
}
