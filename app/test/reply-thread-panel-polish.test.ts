import { expect, test } from "bun:test";
import { createClientState } from "@client/client-state.ts";
import { mentionPickerComponent } from "@client/composer-pickers.ts";
import { createMessageActions } from "@client/message-actions.ts";
import { createPopupOpener, menuUnderPlacement } from "@client/popups.ts";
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
