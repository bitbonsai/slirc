import { inMacApp } from "@client/native-shell.ts";
import { conversationId } from "@client/model.ts";
import { channelToken, inviteToken, mentionToken } from "@client/mentions.ts";
import { helpInsert, type HelpTopic } from "@client/help.ts";
import { isApplePlatform, isJumpShortcut, isWorkspacesShortcut, type JumpRow } from "@client/jump.ts";
import { isChannelSearchShortcut, isGlobalSearchShortcut, type SearchScope } from "@client/search.ts";
import type { createTranscript } from "@client/transcript.ts";
import type { createComposerEditor } from "@client/composer-editor.ts";
import type { createEmojiPicker } from "@client/emoji-picker.ts";
import type { createGiphyPicker } from "@client/giphy-picker.ts";
import type { RuntimeState } from "@client/core/runtime-state.ts";
import type { ClientState } from "@client/client-state.ts";

export interface WindowEventsDeps {
  state: Pick<RuntimeState, "roomId">;
  ui: Pick<ClientState, "authenticated" | "composer" | "mentionOpen" | "channelOpen" | "replyThreadCaret" | "replyThreadDraft" | "replyThreadFocused" | "replyThreadRootId" | "slashOpen" | "workspaceDialog"> & { openWorkspaces: () => void };
  signal: AbortSignal;
  transcript: () => ReturnType<typeof createTranscript>;
  editor: () => ReturnType<typeof createComposerEditor>;
  threadEditor?: () => ReturnType<typeof createComposerEditor>;
  emoji: () => ReturnType<typeof createEmojiPicker>;
  giphy: () => ReturnType<typeof createGiphyPicker>;
  openJump: () => void;
  canSearchChannel: () => boolean;
  canSearchGlobal: () => boolean;
  openChannelSearch: (scope?: SearchScope) => void;
  openSearchHit: (hit: { channel: string; isDirect?: boolean; directNick?: string; focusId: string }) => void;
  selectConversation: (id: string | null, focusMessageId?: string, focusThread?: boolean) => void;
  openRoom: (room?: string) => void;
  openDirect: (nick: string, deliberate?: boolean) => Promise<void>;
  replaceComposerText: (text: string) => void;
  chooseCommandByName: (name: string) => void;
}

export function createWindowEvents(deps: WindowEventsDeps) {
  const { state: rs, ui, signal, transcript, editor, threadEditor, emoji, giphy, openJump, canSearchChannel, canSearchGlobal, openChannelSearch, openSearchHit, selectConversation, openRoom, openDirect, replaceComposerText, chooseCommandByName } = deps;

  const applePlatform = isApplePlatform();

  window.addEventListener("keydown", (event) => {
    if (!isJumpShortcut(event, applePlatform) || !ui.authenticated) return;
    const open = document.querySelector("dialog[open]");
    if (open && open.id !== "jump-dialog") return;
    event.preventDefault();
    openJump();
  }, { signal });

  window.addEventListener("keydown", (event) => {
    const isGlobal = isGlobalSearchShortcut(event, applePlatform);
    const isLocal = !isGlobal && isChannelSearchShortcut(event, applePlatform);
    if (!isGlobal && !isLocal) return;
    if (isGlobal ? !canSearchGlobal() : (!canSearchChannel() && !canSearchGlobal())) return;
    const open = document.querySelector("dialog[open]");
    if (open && open.id !== "channel-search-dialog") return;
    event.preventDefault();
    openChannelSearch(isGlobal ? "all" : undefined);
  }, { signal });

  window.addEventListener("slirc:channel-search-pick", (event) => {
    const detail = (event as CustomEvent<{ conversationId?: unknown; focusId?: unknown; channel?: unknown; isDirect?: unknown; directNick?: unknown }>).detail;
    if (typeof detail?.focusId !== "string") return;
    if (typeof detail?.channel === "string" && detail.channel) {
      openSearchHit({
        channel: detail.channel,
        isDirect: detail.isDirect === true,
        directNick: typeof detail.directNick === "string" ? detail.directNick : undefined,
        focusId: detail.focusId,
      });
      return;
    }
    if (typeof detail?.conversationId !== "string" || detail.conversationId !== rs.roomId) return;
    else selectConversation(detail.conversationId, detail.focusId);
  }, { signal });

  const macApp = inMacApp();

  window.addEventListener("keydown", (event) => {
    if (macApp || !isWorkspacesShortcut(event, applePlatform) || !ui.authenticated) return;
    event.preventDefault();
    const open = document.querySelector("dialog[open]");
    if (open || ui.workspaceDialog) return;
    ui.openWorkspaces();
  }, { signal });

  window.addEventListener("slirc:jump-pick", (event) => {
    const row = (event as CustomEvent<{ row?: JumpRow }>).detail?.row;
    if (!row) return;
    if (row.kind === "channel" || row.kind === "group") openRoom(row.target);
    else void openDirect(row.target, true);
  }, { signal });

  window.addEventListener("slirc:open-room", (event) => {
    const channel = (event as CustomEvent<{ channel?: unknown }>).detail?.channel;
    if (typeof channel === "string") openRoom(channel);
  }, { signal });

  window.addEventListener("slirc:slash-open", (event) => {
    ui.slashOpen = !!(event as CustomEvent<{ open?: unknown }>).detail?.open;
  }, { signal });

  window.addEventListener("slirc:mention-open", (event) => {
    ui.mentionOpen = !!(event as CustomEvent<{ open?: unknown }>).detail?.open;
  }, { signal });

  window.addEventListener("slirc:channel-open", (event) => {
    ui.channelOpen = !!(event as CustomEvent<{ open?: unknown }>).detail?.open;
  }, { signal });

  window.addEventListener("slirc:channel-pick", (event) => {
    const channel = (event as CustomEvent<{ channel?: unknown }>).detail?.channel;
    if (typeof channel !== "string" || !channel) return;
    const text = String(ui.composer ?? "");
    const input = document.querySelector<HTMLElement>("#input");
    const caret = input ? editor().composerSelectionOffset(input) : text.length;
    const token = channelToken(text, caret);
    if (!token) return;
    const after = text.slice(caret);
    const insert = channel + (after.startsWith(" ") ? "" : " ");
    const updated = text.slice(0, token.start) + insert + after;
    replaceComposerText(updated);
    if (input) editor().setComposerSelection(input, editor().displayOffsetAtSource(updated, token.start + insert.length));
    emoji().syncCaret();
  }, { signal });

  window.addEventListener("slirc:mention-pick", (event) => {
    const nick = (event as CustomEvent<{ nick?: unknown }>).detail?.nick;
    if (typeof nick !== "string" || !nick) return;
    if (ui.replyThreadFocused && ui.replyThreadRootId) {
      const text = String(ui.replyThreadDraft ?? "");
      const input = document.querySelector<HTMLElement>("#reply-thread-input");
      const activeEditor = threadEditor?.() ?? editor();
      const caret = input ? activeEditor.composerSelectionOffset(input) : (ui.replyThreadCaret ?? text.length);
      const token = mentionToken(text, caret);
      if (!token) return;
      const after = text.slice(caret);
      const insert = "@" + nick + (after.startsWith(" ") ? "" : " ");
      const updated = text.slice(0, token.start) + insert + after;
      const nextCaret = token.start + insert.length;
      ui.replyThreadDraft = updated;
      ui.replyThreadCaret = nextCaret;
      if (input) {
        activeEditor.renderComposerMarkdown(input, updated, activeEditor.displayOffsetAtSource(updated, nextCaret));
        activeEditor.resizeComposer();
        input.focus();
      }
      return;
    }
    const text = String(ui.composer ?? "");

    if (inviteToken(text) !== null) { replaceComposerText(`/invite @${nick} `); return; }
    const input = document.querySelector<HTMLElement>("#input");
    const caret = input ? editor().composerSelectionOffset(input) : text.length;
    const token = mentionToken(text, caret);
    if (!token) return;

    const after = text.slice(caret);
    const insert = "@" + nick + (after.startsWith(" ") ? "" : " ");
    const updated = text.slice(0, token.start) + insert + after;
    replaceComposerText(updated);
    if (input) editor().setComposerSelection(input, editor().displayOffsetAtSource(updated, token.start + insert.length));
    emoji().syncCaret();
  }, { signal });

  window.addEventListener("slirc:help-pick", (event) => {
    const row = (event as CustomEvent<{ row?: HelpTopic }>).detail?.row;
    if (!row) return;
    if (row.url) { window.open(row.url, "_blank", "noopener,noreferrer"); return; }
    const insert = helpInsert(row);
    if (!insert) return;
    replaceComposerText(insert);
  }, { signal });

  window.addEventListener("slirc:slash-run", (event) => {
    const name = (event as CustomEvent<{ name?: unknown }>).detail?.name;
    if (typeof name === "string") chooseCommandByName(name);
  }, { signal });

  window.addEventListener("slirc:giphy-send", (event) => {
    void giphy().chooseGiphy((event as CustomEvent<{ preview?: unknown; url?: unknown; title?: unknown }>).detail as { preview: string; url: string; title: string });
  }, { signal });

}
