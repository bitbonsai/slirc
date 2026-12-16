import { expect, test } from "bun:test";
import { createClientState } from "@client/client-state.ts";
import { mentionPickerComponent } from "@client/composer-pickers.ts";
import { createMessageActions } from "@client/message-actions.ts";
import { createPopupOpener, menuUnderPlacement } from "@client/popups.ts";
import { formatThreadTime, formatTime } from "@client/presentation.ts";
import { createReplyThreadActions } from "@client/features/reply-thread-actions.ts";
import { type Message } from "@client/model.ts";

test("the panel menu sits under the More button, right edge aligned, kept 8px from the screen edge", () => {
  expect(menuUnderPlacement({ right: 1000, bottom: 120 }, { width: 1024 })).toEqual({ right: 24, top: 124 });
  expect(menuUnderPlacement({ right: 1024, bottom: 120 }, { width: 1024 })).toEqual({ right: 8, top: 124 });
});

test("toggleMenuAt opens the panel's menu, and a second press closes it", () => {
  const core = createClientState(true, false);
  const actions = createMessageActions(<T extends object>(value: T) => value, {
    core, nextTick: async (cb?: () => void) => { cb?.(); }, openPopup: createPopupOpener(),
    canEdit: () => false, canDelete: () => false, startEdit() {}, quoteMessage() {}, openThreadForMessage: async () => {},
    chooseReaction() {}, focusComposer() {}, deleteMessage: async () => {}, focusAfterDelete() {},
  } as any);
  const message = { id: "m1", serverId: "s1" } as Message;
  actions.toggleMenuAt(message);
  expect(actions.actionMessageId).toBe("m1");
  expect(actions.panelMenu).toBe(true);
  actions.toggleMenuAt(message);
  expect(actions.actionMessageId).toBe("");
  expect(actions.panelMenu).toBe(false);
  actions.toggleThreadMenu(message); // the row's own menu is not the panel's
  expect(actions.panelMenu).toBe(false);
});

test("toggleMenuAt tracks the clicked reply trigger and right-click in the panel opens the panel menu", () => {
  const core = createClientState(true, false);
  const root = { id: "m1", serverId: "s1", state: "confirmed" } as Message;
  const reply = { id: "m2", serverId: "s2", state: "confirmed" } as Message;
  core.messages = [root, reply];
  const actions = createMessageActions(<T extends object>(value: T) => value, {
    core, nextTick: async (cb?: () => void) => { cb?.(); }, openPopup: createPopupOpener(),
    canEdit: () => false, canDelete: () => false, startEdit() {}, quoteMessage() {}, openThreadForMessage: async () => {},
    chooseReaction() {}, focusComposer() {}, deleteMessage: async () => {}, focusAfterDelete() {},
  } as any);
  const rootBtn = { isConnected: true } as unknown as HTMLElement;
  const replyBtn = { isConnected: true } as unknown as HTMLElement;

  actions.toggleMenuAt(root, rootBtn);
  expect(actions.actionMessageId).toBe("m1");
  expect(actions.panelMenuAnchor()).toBe(rootBtn);

  actions.toggleMenuAt(reply, replyBtn);
  expect(actions.actionMessageId).toBe("m2");
  expect(actions.panelMenu).toBe(true);
  expect(actions.panelMenuAnchor()).toBe(replyBtn);

  actions.toggleMenuAt(reply, replyBtn);
  expect(actions.actionMessageId).toBe("");
  expect(actions.panelMenuAnchor()).toBeNull();

  let prevented = false;
  actions.pressContextMenu({ clientX: 420, clientY: 260, target: null, preventDefault() { prevented = true; } } as unknown as MouseEvent, reply, true);
  expect(prevented).toBe(true);
  expect(actions.panelMenu).toBe(true);
  expect(actions.actionMessageId).toBe("m2");
  expect(actions.menuPoint).toEqual({ x: 420, y: 260 });
});

test("mentionPicker autocompletes @mentions in the focused reply thread composer", () => {
  const picker: any = Object.assign(mentionPickerComponent(), {
    account: "bitbonsai",
    composer: "no mention here",
    replyThreadRootId: "root-1",
    replyThreadFocused: true,
    replyThreadDraft: "Done @ru",
    replyThreadCaret: 8,
    roomMembers: ["bitbonsai", "rui", "ada"],
    contacts: [],
    directs: [],
    messages: [],
    agentProfiles: {},
  });
  expect(picker.matches()).toEqual(["rui"]);

  picker.replyThreadFocused = false;
  expect(picker.matches()).toEqual([]);
});

test("formatThreadTime shows bare time today, Yesterday yesterday, and short date for older messages", () => {
  const now = new Date(2026, 11, 16, 9, 0, 0);
  const today = new Date(2026, 11, 16, 7, 12, 0).toISOString();
  const yesterday = new Date(2026, 11, 15, 18, 12, 0).toISOString();
  const earlier = new Date(2026, 11, 10, 14, 5, 0).toISOString();
  const lastYear = new Date(2025, 4, 3, 11, 30, 0).toISOString();

  expect(formatThreadTime(today, now)).toBe(formatTime(today));
  expect(formatThreadTime(yesterday, now)).toBe(`Yesterday ${formatTime(yesterday)}`);
  expect(formatThreadTime(earlier, now)).toContain(formatTime(earlier));
  expect(formatThreadTime(earlier, now)).not.toBe(formatTime(earlier));
  expect(formatThreadTime(lastYear, now)).toContain("2025");
});

test("shell markup guards main menu against panelMenu, includes Copy text, and mounts unified thread composer", async () => {
  const html = await Bun.file(new URL("../public/index.html", import.meta.url)).text();
  expect(html).toContain(":style=\"actions.actionMessageId === message.id && !actions.panelMenu ? actions.menuStyle() : 'display:none'\"");
  expect(html).toContain("copyMessageText(message)");
  expect(html).toContain("actions.fromSheet(copyMessageText)");
  expect(html).toContain('id="reply-thread-input" class="composer-input" contenteditable="true"');
  expect(html).toContain("threadEditor.composerKeydown($event)");
  expect(html).toContain("pickReplyThreadMedia($event)");
  expect(html).toContain("formatThreadTime(message.time)");
});

test("sendReplyThread uploads staged images and queues replyTo with caption + URL", async () => {
  const ui = createClientState(true, false);
  ui.sendEnabled = true;
  ui.replyThreadRootId = "root-1";
  ui.replyThreadDraft = "Look at this";
  ui.replyThreadBroadcast = true;
  ui.messages = [{ id: "m1", serverId: "root-1", authorNick: "rui", text: "hi", time: "2026-12-16T06:00:00Z", state: "confirmed" } as Message];
  ui.replyThreadMedia = {
    revision: "rev-1",
    photos: [{ name: "shot.png", mime: "image/png", bytes: new Uint8Array([1, 2, 3]), objectUrl: "blob:fake" }],
  };

  const queued: { roomId: string; text: string; options?: { replyTo?: string; broadcast?: boolean } }[] = [];
  const uploads: unknown[] = [];
  const origRevoke = URL.revokeObjectURL;
  const origLocation = globalThis.location;
  URL.revokeObjectURL = () => {};
  (globalThis as any).location = { origin: "https://chat.example.com" };
  try {
    const thread = createReplyThreadActions({
      state: {
        authorized: [{ conversationId: "conv-1", wireTarget: "#open", kind: "room" } as any],
        bridge: { enabled: new Set(["draft/multiline"]) } as any,
        composer: null,
        composerTextByConversation: new Map(),
        outbox: {} as any,
        roomId: "conv-1",
        scope: { accountId: "acc-1", account: "bitbonsai" } as any,
      },
      ui,
      nextTick: () => {},
      actions: () => ({ closeActions() {} } as any),
      members: () => ({ open: false, dismiss() {} } as any),
      replyThreads: () => ({ refresh: async () => {} } as any),
      transcript: () => ({ focus() {} } as any),
      emoji: () => ({ custom: [] } as any),
      editor: () => ({ resizeComposer() {} } as any),
      threadEditor: () => ({ resizeComposer() {}, focusComposer() {} } as any),
      uploadMedia: async (input) => { uploads.push(input); return "/uploads/img-1.png"; },
      openDirect: async () => {},
      openRoom: () => {},
      queueConversationText: async (roomId, text, options) => { queued.push({ roomId, text, options }); },
    });

    await thread.sendReplyThread();
    expect(uploads.length).toBe(1);
    expect(queued).toEqual([{
      roomId: "conv-1",
      text: "Look at this\nhttps://chat.example.com/uploads/img-1.png",
      options: { replyTo: "root-1", broadcast: true },
    }]);
    expect(ui.replyThreadDraft).toBe("");
    expect(ui.replyThreadMedia).toBeNull();
    expect(ui.replyThreadBroadcast).toBe(false);
  } finally {
    URL.revokeObjectURL = origRevoke;
    (globalThis as any).location = origLocation;
  }
});
