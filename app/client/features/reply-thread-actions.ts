import { emojiText } from "@client/emoji.ts";
import { conversationId, foldIdentifier, type Message } from "@client/model.ts";
import type { ReplyThreadItem, createReplyThreadList } from "@client/reply-thread-list.ts";
import { bytesToBase64, randomId, validateMultiline, validateText } from "@client/protocol.ts";
import { pendingThreadFallbackText } from "@client/threads.ts";
import { broadcastParent, buildReplyIndex, replyThreadReplies, replyThreadRoot, replyThreadSummary, type ReplyThreadSummary } from "@client/reply-threads.ts";
import { MAX_PHOTOS, pastedImages, photoMessages, type StagedMedia, type StagedPhoto } from "@client/media-send.ts";
import { isVideoMime, pickAttachment } from "@client/media.ts";
import { closeUnclosedCodeFence } from "@client/render.ts";
import { noteUserActivity } from "@client/search-index.ts";
import type { createMessageActions } from "@client/message-actions.ts";
import type { createMembersPanel } from "@client/members-panel.ts";
import type { createTranscript } from "@client/transcript.ts";
import type { createEmojiPicker } from "@client/emoji-picker.ts";
import type { createComposerEditor } from "@client/composer-editor.ts";
import type { RuntimeState } from "@client/core/runtime-state.ts";
import type { ClientState } from "@client/client-state.ts";

export interface ReplyThreadActionsDeps {
  state: Pick<RuntimeState, "authorized" | "bridge" | "composer" | "composerTextByConversation" | "outbox" | "roomId" | "scope">;
  ui: Pick<ClientState, "activeThread" | "composer" | "currentConversationId" | "mentionOpen" | "messages" | "pendingThread" | "replyThreadBroadcast" | "replyThreadCaret" | "replyThreadDragActive" | "replyThreadDraft" | "replyThreadError" | "replyThreadFaded" | "replyThreadFocused" | "replyThreadMedia" | "replyThreadMediaBusy" | "replyThreadRootId" | "roomLabel" | "sendEnabled">;
  nextTick: (callback?: () => void) => unknown;
  actions: () => ReturnType<typeof createMessageActions>;
  members: () => ReturnType<typeof createMembersPanel>;
  replyThreads: () => ReturnType<typeof createReplyThreadList>;
  transcript: () => ReturnType<typeof createTranscript>;
  emoji: () => ReturnType<typeof createEmojiPicker>;
  editor: () => ReturnType<typeof createComposerEditor>;
  threadEditor?: () => ReturnType<typeof createComposerEditor>;
  uploadMedia?: (input: { channel: string; kind: "image" | "video"; mime: string; data: string; accountId: string; width?: number; height?: number }) => Promise<string>;
  probeVideoDims?: (file: File) => Promise<{ width: number; height: number } | null>;
  openDirect: (nick: string) => Promise<void>;
  openRoom: (room?: string) => void;
  queueConversationText: (conversationId: string, text: string, options?: { replyTo?: string; broadcast?: boolean }) => Promise<void>;
}

export function createReplyThreadActions(deps: ReplyThreadActionsDeps) {
  const { state: rs, ui, nextTick, actions, members, replyThreads, transcript, emoji, editor, threadEditor, uploadMedia, probeVideoDims, openDirect, openRoom, queueConversationText } = deps;

  function clearReplyThreadMedia(): void {
    for (const photo of ui.replyThreadMedia?.photos ?? []) URL.revokeObjectURL(photo.objectUrl);
    ui.replyThreadMedia = null;
    ui.replyThreadMediaBusy = false;
    ui.replyThreadDragActive = false;
  }

  async function addReplyThreadFiles(files: File[]): Promise<void> {
    if (!files.length || !ui.replyThreadRootId || ui.replyThreadMediaBusy) return;
    ui.replyThreadError = "";
    const existing = ui.replyThreadMedia?.photos ?? [];
    const added: StagedPhoto[] = [];
    for (const file of files) {
      if (existing.length + added.length >= MAX_PHOTOS) {
        ui.replyThreadError = `You can attach up to ${MAX_PHOTOS} files per message.`;
        break;
      }
      const checked = pickAttachment(file);
      if (!checked.ok) {
        ui.replyThreadError = checked.error;
        continue;
      }
      try {
        const bytes = new Uint8Array(await file.arrayBuffer());
        const dims = isVideoMime(checked.mime) && probeVideoDims ? await probeVideoDims(file) : null;
        added.push({
          name: file.name || (isVideoMime(checked.mime) ? "video" : "photo"),
          mime: checked.mime,
          bytes,
          objectUrl: URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: checked.mime })),
          ...(dims ? dims : {}),
        });
      } catch {
        ui.replyThreadError = "Could not read that file.";
      }
    }
    if (added.length) {
      ui.replyThreadMedia = { revision: randomId(), photos: [...existing, ...added] };
      if (!matchMedia("(pointer: coarse)").matches) threadEditor?.().focusComposer();
    }
  }

  function pickReplyThreadMedia(event: Event): void {
    const input = event.target as HTMLInputElement;
    const files = [...(input.files ?? [])];
    input.value = "";
    void addReplyThreadFiles(files);
  }

  function pasteReplyThreadMedia(event: ClipboardEvent): void {
    const files = pastedImages(event.clipboardData);
    if (files.length) void addReplyThreadFiles(files);
  }

  function removeReplyThreadMedia(index: number): void {
    const current = ui.replyThreadMedia;
    if (!current || ui.replyThreadMediaBusy) return;
    const removed = current.photos[index];
    if (removed) URL.revokeObjectURL(removed.objectUrl);
    const remaining = current.photos.filter((_, i) => i !== index);
    ui.replyThreadMedia = remaining.length ? { revision: randomId(), photos: remaining } : null;
  }

  function carriesFiles(event: DragEvent): boolean {
    return [...(event.dataTransfer?.types ?? [])].includes("Files");
  }

  function onReplyThreadDragOver(event: DragEvent): void {
    if (!carriesFiles(event)) return;
    event.preventDefault();
    ui.replyThreadDragActive = true;
  }

  function onReplyThreadDragLeave(event: DragEvent): void {
    if (event.relatedTarget && (event.currentTarget as Node).contains(event.relatedTarget as Node)) return;
    ui.replyThreadDragActive = false;
  }

  function onReplyThreadDrop(event: DragEvent): void {
    if (!carriesFiles(event)) return;
    event.preventDefault();
    ui.replyThreadDragActive = false;
    void addReplyThreadFiles([...(event.dataTransfer?.files ?? [])]);
  }

  function canSendReplyThread(): boolean {
    const hasContent = !!String(ui.replyThreadDraft ?? "").trim() || !!ui.replyThreadMedia?.photos.length;
    return hasContent && ui.sendEnabled && !ui.replyThreadMediaBusy;
  }

  function replyThreadSummaryFor(message: Message | null | undefined): ReplyThreadSummary | null {
    if (!message || ui.activeThread) return null;
    return replyThreadSummary(buildReplyIndex(ui.messages), message);
  }

  function replyThreadBroadcastParent(message: Message | null | undefined): Message | null {
    if (!message || ui.activeThread) return null;
    return broadcastParent(buildReplyIndex(ui.messages), message);
  }

  function openReplyThread(target: Message | string | null | undefined): void {
    const rootId = typeof target === "string" ? target : target?.serverId;
    if (!rootId || ui.activeThread) return;
    // Opening a thread pulls its history: the search backfill holds off, as it does for a send.
    noteUserActivity();
    actions().closeActions();
    if (members().open) members().dismiss();
    ui.replyThreadRootId = rootId;
    ui.replyThreadFaded = { ...ui.replyThreadFaded, [rootId]: true };
    ui.replyThreadError = "";
    void replyThreads().refresh();
    void nextTick(() => {
      const focusInput = () => {
        if (ui.replyThreadRootId !== rootId) return;
        const stream = document.querySelector<HTMLElement>("#reply-thread-stream");
        if (stream) stream.scrollTop = stream.scrollHeight;
        document.querySelector<HTMLElement>("#reply-thread-input")?.focus({ preventScroll: true });
      };
      focusInput();
      requestAnimationFrame(focusInput);
    });
  }

  // A row in the THREADS group: show its channel or DM, then the thread over it.
  function showReplyThread(entry: ReplyThreadItem): void {
    const item = rs.authorized.find((candidate) => candidate.kind !== "thread" && foldIdentifier(candidate.wireTarget) === foldIdentifier(entry.channel));
    if (!item) return;
    if (ui.currentConversationId !== item.conversationId) {
      if (item.kind === "dm" && entry.nick) void openDirect(entry.nick); else openRoom(item.wireTarget);
    }
    let tries = 0;
    const open = () => {
      if (ui.currentConversationId === item.conversationId) openReplyThread(entry.rootId);
      else if ((tries += 1) < 40) setTimeout(open, 50);
    };
    open();
  }

  function closeReplyThread(): void {
    ui.replyThreadRootId = "";
    ui.replyThreadDraft = "";
    ui.replyThreadFocused = false;
    ui.replyThreadCaret = 0;
    ui.replyThreadBroadcast = false;
    ui.replyThreadError = "";
    clearReplyThreadMedia();
    window.dispatchEvent(new CustomEvent("slirc:mention-reset"));
    document.body.classList.toggle("reply-thread-docked", false);
  }

  // Phone back arrow (and the iOS edge swipe that presses it): back to the channel, at the parent.
  function backFromReplyThread(): void {
    const rootId = ui.replyThreadRootId;
    closeReplyThread();
    if (rootId) transcript().focus(rootId);
  }

  function activeReplyThreadRoot(): Message | null {
    if (!ui.replyThreadRootId) return null;
    return replyThreadRoot(buildReplyIndex(ui.messages), ui.replyThreadRootId);
  }

  function activeReplyThreadReplies(): Message[] {
    if (!ui.replyThreadRootId) return [];
    return replyThreadReplies(buildReplyIndex(ui.messages), ui.replyThreadRootId);
  }

  function replyThreadKeydown(event: KeyboardEvent): void {
    if (ui.mentionOpen && !event.isComposing) {
      if (event.key === "ArrowDown") { event.preventDefault(); window.dispatchEvent(new CustomEvent("slirc:mention-move", { detail: { delta: 1 } })); return; }
      if (event.key === "ArrowUp") { event.preventDefault(); window.dispatchEvent(new CustomEvent("slirc:mention-move", { detail: { delta: -1 } })); return; }
      if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); window.dispatchEvent(new CustomEvent("slirc:mention-dismiss")); return; }
      if ((event.key === "Enter" && !event.shiftKey) || event.key === "Tab") { event.preventDefault(); window.dispatchEvent(new CustomEvent("slirc:mention-choose")); return; }
    }
    if (event.key === "Escape") {
      event.preventDefault();
      closeReplyThread();
      return;
    }
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      void sendReplyThread();
    }
  }

  async function sendReplyThread(): Promise<void> {
    const root = activeReplyThreadRoot();
    const rootId = root?.serverId ?? ui.replyThreadRootId;
    if (!rootId || !rs.roomId || !rs.outbox || !rs.scope || ui.replyThreadMediaBusy) return;
    const rawDraft = closeUnclosedCodeFence(String(ui.replyThreadDraft ?? ""));
    const raw = rawDraft.trim();
    const staged = ui.replyThreadMedia;
    if (!raw && !staged?.photos.length) return;
    const broadcast = !!ui.replyThreadBroadcast;
    ui.replyThreadError = "";

    const validateLine = (text: string): void => {
      const wireText = emojiText(text, emoji().custom);
      const check = wireText.includes("\n") ? validateMultiline(wireText.split("\n")) : validateText(wireText);
      if (!check.ok) throw new Error(check.error ?? "Cannot send that reply.");
      if (text.includes("\n") && !rs.bridge?.enabled.has("draft/multiline")) {
        throw new Error("This server cannot send multiline messages.");
      }
    };

    try {
      let messages: string[];
      if (staged?.photos.length) {
        if (!uploadMedia) throw new Error("Uploads are not available here.");
        const channel = rs.authorized.find((entry) => entry.conversationId === rs.roomId)?.wireTarget;
        if (!channel) throw new Error("Conversation is no longer authorized.");
        if (raw) validateLine(raw);
        ui.replyThreadMediaBusy = true;
        const urls: string[] = [];
        for (const photo of staged.photos) {
          if (!photo.uploadedUrl) {
            const path = await uploadMedia({
              channel,
              kind: isVideoMime(photo.mime) ? "video" : "image",
              mime: photo.mime,
              data: bytesToBase64(photo.bytes),
              accountId: rs.scope.accountId,
              ...(photo.width && photo.height ? { width: photo.width, height: photo.height } : {}),
            });
            photo.uploadedUrl = new URL(path, location.origin).href;
          }
          urls.push(photo.uploadedUrl);
        }
        messages = photoMessages(raw, urls, validateLine);
      } else {
        validateLine(raw);
        messages = [raw];
      }
      for (const body of messages) {
        await queueConversationText(rs.roomId, body, { replyTo: rootId, broadcast });
      }
      ui.replyThreadDraft = "";
      ui.replyThreadBroadcast = false;
      clearReplyThreadMedia();
      threadEditor?.().resizeComposer();
      void nextTick(() => {
        const stream = document.querySelector<HTMLElement>("#reply-thread-stream");
        if (stream) stream.scrollTop = stream.scrollHeight;
      });
    } catch (error) {
      ui.replyThreadMediaBusy = false;
      ui.replyThreadError = error instanceof Error ? error.message : "Could not send reply.";
    }
  }

  // Back to the parent as it was: its label, and its draft with any thread text appended. Runs
  // while the parent is still selected, so `composer` is the parent's.
  function abandonPendingThread(): void {
    const pending = ui.pendingThread;
    if (!pending) return;
    ui.pendingThread = null;
    if (rs.roomId !== pending.conversationId) return;
    ui.roomLabel = pending.roomLabel;
    const text = pendingThreadFallbackText(pending.savedText, String(ui.composer ?? ""));
    ui.composer = text;
    if (text !== pending.savedText) rs.composer?.edit(text);
    rs.composerTextByConversation.set(pending.conversationId, text);
    editor().resizeComposer();
  }

  return { replyThreadSummaryFor, replyThreadBroadcastParent, openReplyThread, showReplyThread, closeReplyThread, backFromReplyThread, activeReplyThreadRoot, activeReplyThreadReplies, replyThreadKeydown, sendReplyThread, abandonPendingThread, pickReplyThreadMedia, pasteReplyThreadMedia, removeReplyThreadMedia, onReplyThreadDragOver, onReplyThreadDragLeave, onReplyThreadDrop, canSendReplyThread };
}
