// An agent's draft for the owner's DM: it fills that DM's composer draft, never sends, and keeps
// what the owner is already typing on top.
import { expect, test } from "bun:test";
import { type Draft } from "../client/model.ts";
import { type StickyNote } from "../client/reminder-notice.ts";
import { Composer } from "../client/drafts.ts";
import { createAgentDraft, mergeAgentDraft } from "../client/features/agent-draft.ts";

test("merge keeps the owner's text on top and is idempotent", () => {
  expect(mergeAgentDraft("", "Hi ada")).toBe("Hi ada");
  expect(mergeAgentDraft("  \n", "Hi ada")).toBe("Hi ada");
  expect(mergeAgentDraft("my note  ", "Hi ada")).toBe("my note\n\nHi ada");
  expect(mergeAgentDraft("my note\n\nHi ada", "Hi ada")).toBe("my note\n\nHi ada");
});

function make(roomId: string | null = null) {
  const stored = new Map<string, Draft>();
  const state = { roomId, composer: null as Composer | null, composerTextByConversation: new Map<string, string>() };
  const ui = { composer: "" as unknown, stickies: [] as StickyNote[], directs: [{ nick: "ada", channel: "#dm-ada-bitbonsai" }] };
  const hints: string[] = [];
  const opened: string[] = [];
  const store = { get: async (id: string) => stored.get(id), put: async (draft: Draft) => { stored.set(draft.conversationId, draft); } };
  const drafts = createAgentDraft({ state, ui, conversationIdForDm: (channel) => channel === "#dm-ada-bitbonsai" ? "dm:ada" : "", store: () => store,
    refresh: async () => {}, onScreen: (id) => id === state.roomId, label: () => "Pi", hint: (text) => hints.push(text), resizeComposer: () => {}, openDraft: (id) => opened.push(id) });
  return { stored, state, ui, hints, opened, drafts, store };
}

test("a draft for a DM that isn't open goes to storage with an Open toast", async () => {
  const t = make();
  await t.drafts.receive({ agent: "pi-bit", nick: "Ada", text: "Is the migration done?" });
  expect(t.stored.get("dm:ada")?.text).toBe("Is the migration done?");
  expect(t.ui.stickies).toEqual([{ id: "agent-draft:ada", text: "Pi left a draft for Ada", action: "Open", conversationId: "dm:ada" }]);
  expect(t.drafts.open("agent-draft:ada")).toBe(true);
  expect(t.opened).toEqual(["dm:ada"]);
  expect(t.ui.stickies).toEqual([]);
  expect(t.drafts.open("update")).toBe(false);
});

test("a stored draft the owner wrote stays on top", async () => {
  const t = make();
  t.stored.set("dm:ada", { conversationId: "dm:ada", revision: "r1", text: "thanks!", updatedAt: 1 });
  await t.drafts.receive({ agent: "pi-bit", nick: "ada", text: "Is the migration done?" });
  expect(t.stored.get("dm:ada")?.text).toBe("thanks!\n\nIs the migration done?");
  expect(t.ui.stickies[0].text).toBe("Pi left a draft for ada, below yours");
});

test("with the DM open, the composer gets it below what the owner is typing, and nothing is sent", async () => {
  const t = make("dm:ada");
  const composer = new Composer("dm:ada", { put: t.store.put });
  composer.edit("hm");
  t.state.composer = composer;
  await t.drafts.receive({ agent: "pi-bit", nick: "ada", text: "Is the migration done?" });
  expect(composer.text).toBe("hm\n\nIs the migration done?");
  expect(t.ui.composer).toBe("hm\n\nIs the migration done?");
  expect(composer.committing).toBe(false);
  expect(t.hints).toEqual(["Pi left a draft for ada, below yours"]);
  expect(t.ui.stickies).toEqual([]);
});

test("a DM this tab doesn't hold is skipped", async () => {
  const t = make();
  await t.drafts.receive({ agent: "pi-bit", nick: "eve", text: "hi" });
  expect(t.stored.size).toBe(0);
  expect(t.ui.stickies).toEqual([]);
});
