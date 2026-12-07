import { conversationId, type Message } from "@client/model.ts";
import type { AuthorizedConversation } from "@client/sync.ts";
import { NOTES_CONVERSATION_ID } from "@client/navigation.ts";
import { jumpRows, type JumpRow } from "@client/jump.ts";
import { agentFor } from "@client/agent-roster.ts";
import { embedMetaFromResponse, type EmbedMeta } from "@client/embed.ts";
import { mapGlobalSearchHits, parseGlobalSearchQuery, searchConversation, searchNotes, type SearchKind, type SearchScope } from "@client/search.ts";
import { searchIndexed, type SearchTarget } from "@client/search-index.ts";
import { recallStep, sentTexts, type Recall } from "@client/composer-history.ts";
import type { createPopupOpener } from "@client/popups.ts";
import type { createLinksView } from "@client/links-view.ts";
import type { createNotes } from "@client/notes.ts";
import type { createPolls } from "@client/polls.ts";
import type { createView } from "@client/view.ts";
import type { RuntimeState } from "@client/core/runtime-state.ts";
import type { ClientState } from "@client/client-state.ts";

export interface SearchDeps {
  state: Pick<RuntimeState, "authorized" | "db" | "directories" | "roomId" | "stopped" | "sync">;
  ui: Pick<ClientState, "account" | "agentProfiles" | "authenticated" | "channel" | "channels" | "composer" | "directs" | "editingMessageId" | "embeds" | "isDesktop" | "messages" | "mobileNav" | "notesOpen" | "pendingDm" | "pendingThread" | "roomLabel" | "searchIndexMore" | "threads"> & { nick?: string; view: ReturnType<typeof createView> };
  openPopup: ReturnType<typeof createPopupOpener>;
  notes: ReturnType<typeof createNotes>;
  library: () => ReturnType<typeof createLinksView>;
  polls: () => ReturnType<typeof createPolls>;
  isGroupRoom: (wireTarget: string) => boolean;
  isOpenRoom: (room: string) => boolean;
  unreadCount: (id: string) => number;
  roomLabelFor: (wireTarget: string) => string;
  conversationIdForDm: (channel: string) => string;
  contactList: () => string[];
  activeChannelArchived: () => boolean;
  offlineFolded: (message: Message) => boolean;
  /** Nicks this member blocked; their messages and conversations stay out of search. */
  blockedNicks: () => string[];
  replaceComposerText: (text: string) => void;
}

export function createSearch(deps: SearchDeps) {
  const { state: rs, ui, openPopup, notes, library, polls, isGroupRoom, isOpenRoom, unreadCount, roomLabelFor, conversationIdForDm, contactList, activeChannelArchived, offlineFolded, blockedNicks, replaceComposerText } = deps;

  // Every authorized conversation as the local index sees it: a wire target to open, a label to
  // show, and the peer for a DM (whose blocked state hides it from results).
  function searchTargets(): SearchTarget[] {
    const peers = new Map<string, string>();
    for (const item of ui.directs as { nick: string; channel: string }[]) peers.set(conversationIdForDm(item.channel), item.nick);
    const blocked = new Set(blockedNicks().map((nick) => nick.toLowerCase()));
    return rs.authorized.map((conversation) => {
      const peer = peers.get(conversation.conversationId) ?? "";
      const isDirect = conversation.kind === "dm" || !!peer;
      return {
        conversationId: conversation.conversationId,
        channel: conversation.wireTarget,
        label: isDirect && peer ? `@${peer}` : conversation.wireTarget,
        isDirect,
        directNick: peer,
        blocked: !!peer && blocked.has(peer.toLowerCase()),
      };
    });
  }

  // Cmd/Ctrl+K: channels (starred ones too), groups, DMs including agents, then contacts.
  function openJump(): void {
    if (!ui.authenticated) return;
    const isGroup = (wire: string) => isGroupRoom(wire);
    const rows: JumpRow[] = jumpRows({
      channels: ui.channels.filter((item: AuthorizedConversation) => !isGroup(item.wireTarget)).map((item: AuthorizedConversation) => ({
        wireTarget: item.wireTarget, label: item.wireTarget.replace(/^#/, ""), secret: !isOpenRoom(item.wireTarget), unread: unreadCount(item.conversationId),
      })),
      groups: ui.channels.filter((item: AuthorizedConversation) => isGroup(item.wireTarget)).map((item: AuthorizedConversation) => ({
        wireTarget: item.wireTarget, label: roomLabelFor(item.wireTarget), unread: unreadCount(item.conversationId),
      })),
      directs: ui.directs.map((item: { nick: string; channel: string }) => ({ nick: item.nick, name: agentFor(ui.agentProfiles, item.nick)?.name, unread: unreadCount(conversationIdForDm(item.channel)) })),
      people: contactList().map((nick: string) => ({ nick, name: agentFor(ui.agentProfiles, nick)?.name })),
    });
    openPopup();
    window.dispatchEvent(new CustomEvent("slirc:jump-open", { detail: { rows } }));
  }

  function canSearchChannel(): boolean {
    if (!ui.authenticated || rs.stopped || library().on) return false;
    if (ui.view.routed) return false;
    if (!ui.isDesktop && ui.mobileNav !== null) return false;
    if (!rs.roomId || ui.pendingDm) return false;
    return rs.roomId === NOTES_CONVERSATION_ID || rs.directories.has(rs.roomId);
  }

  function canSearchGlobal(): boolean {
    return ui.authenticated && !rs.stopped;
  }

  function canSearch(): boolean {
    return canSearchChannel() || canSearchGlobal();
  }

  function openChannelSearch(initialScope?: SearchScope): void {
    const hasLocal = canSearchChannel() && !!rs.roomId;
    if (!hasLocal && !canSearchGlobal()) return;
    const scope: SearchScope = hasLocal ? (initialScope ?? "local") : "all";
    const targetId = hasLocal && rs.roomId ? rs.roomId : "";
    const isNotes = targetId === NOTES_CONVERSATION_ID;
    const label = isNotes ? "Notes" : (hasLocal ? (ui.roomLabel || String(ui.channel ?? "")) : "");
    const targetDb = rs.db;
    const targetSync = rs.sync;
    const previewTried = new Set<string>();
    openPopup();
    window.dispatchEvent(new CustomEvent("slirc:channel-search-open", {
      detail: {
        conversationId: targetId,
        label,
        isNotes,
        hasLocal,
        scope,
        exhausted: isNotes ? true : (hasLocal ? (targetSync?.isExhausted(targetId) ?? false) : true),
        search: async (query: string, kind: SearchKind | null = null) => {
          if (!hasLocal) return { hits: [], total: 0, parsed: { from: null, terms: [] } };
          if (isNotes) return searchNotes(notes.list, String(ui.account ?? ""), String(ui.nick ?? ""), query, { kind, embeds: ui.embeds });
          if (!targetDb) return { hits: [], total: 0, parsed: { from: null, terms: [] } };
          return searchConversation(targetDb, targetId, query, {
            kind,
            embeds: ui.embeds,
            threads: ui.threads,
            conversations: rs.authorized,
            hidden: (message) => polls().hidesTally(message) || offlineFolded(message),
          });
        },
        // Everywhere: the device's own index, no request. Readable conversations are filtered here,
        // so leaving a channel or blocking someone hides their hits immediately.
        searchGlobal: async (query: string, kind: SearchKind | null = null) => {
          const parsed = parseGlobalSearchQuery(query);
          const parsedTerms = { from: parsed.from, terms: parsed.terms };
          const db = rs.db;
          if (!db) return { hits: [], total: 0, parsed: parsedTerms };
          const { rows, total } = await searchIndexed(db, searchTargets(), parsed, { kind, blocked: blockedNicks() });
          return { hits: mapGlobalSearchHits(rows, query, { embeds: ui.embeds }), total, parsed: parsedTerms };
        },
        // Past the 6-month / 50k cap: keep walking backwards on this device.
        searchOlder: () => ui.searchIndexMore(),
        // Cards for links this device has not rendered yet: ask the server once per link while the palette is open.
        previews: async (urls: string[]) => {
          const fresh = urls.filter((url) => !ui.embeds[url] && !previewTried.has(url)).slice(0, 12);
          for (const url of fresh) previewTried.add(url);
          const found: Record<string, EmbedMeta> = {};
          await Promise.all(fresh.map(async (url) => {
            try {
              const response = await fetch("/api/embed", { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ url }) });
              const meta = response.ok ? embedMetaFromResponse(await response.json()) : null;
              if (meta) found[url] = meta;
            } catch { /* the card stays a plain host line */ }
          }));
          if (!Object.keys(found).length) return false;
          ui.embeds = { ...ui.embeds, ...found };
          return true;
        },
        loadOlder: async () => {
          if (!hasLocal || isNotes || !targetSync) return { loaded: 0, hasMore: false };
          return targetSync.loadOlder(targetId);
        },
      },
    }));
  }

  // Alt+Up / Alt+Down recall. The recall ends when the text no longer matches what it put in the
  // composer (you typed) or the conversation changed.
  let recall: (Recall & { conversationId: string; text: string }) | null = null;

  function recallSent(direction: -1 | 1): boolean {
    if (!rs.roomId || ui.editingMessageId || ui.pendingThread || ui.notesOpen || activeChannelArchived()) return false;
    const current = String(ui.composer ?? "");
    const live = recall && recall.conversationId === rs.roomId && recall.text === current ? recall : null;
    const step = recallStep(sentTexts(ui.messages, String(ui.account ?? "")), live, direction, current);
    if (!step) return false;
    recall = step.state ? { ...step.state, conversationId: rs.roomId, text: step.text } : null;
    replaceComposerText(step.text);
    return true;
  }

  return { openJump, canSearchChannel, canSearchGlobal, canSearch, openChannelSearch, recallSent };
}
