import { afterEach, beforeEach, expect, test } from "bun:test";
import { createPeekView, peekSavedDraft, savePeekDraft, takePeekDraft } from "@client/peek.ts";

process.env.DB_PATH ||= `/tmp/slirc-peek-oauth-${process.pid}.sqlite`;
process.env.ERGO_OPER_USER ||= "oper";
const { oauth, oauthProviders } = await import("../src/routes/oauth.ts");

const storage = new Map<string, string>();
const prevStorage = globalThis.localStorage;

beforeEach(() => {
  storage.clear();
  (globalThis as unknown as { localStorage: Storage }).localStorage = {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => { storage.set(k, v); },
    removeItem: (k: string) => { storage.delete(k); },
    clear: () => storage.clear(),
    key: (i: number) => [...storage.keys()][i] ?? null,
    get length() { return storage.size; },
  };
});

afterEach(() => {
  (globalThis as unknown as { localStorage: Storage }).localStorage = prevStorage;
  delete process.env.SLIRC_GITHUB_OAUTH_CLIENT_ID;
  delete process.env.SLIRC_GITHUB_OAUTH_CLIENT_SECRET;
  delete process.env.SLIRC_GOOGLE_OAUTH_CLIENT_ID;
  delete process.env.SLIRC_GOOGLE_OAUTH_CLIENT_SECRET;
});

test("savePeekDraft, peekSavedDraft, and takePeekDraft preserve a draft for its channel and expire after an hour", () => {
  savePeekDraft("#myarc-feedback", "  Found a bug in Dia import  ", 1000);
  expect(peekSavedDraft(2000)).toEqual({ channel: "#myarc-feedback", text: "Found a bug in Dia import" });
  expect(takePeekDraft("#other", 2000)).toBe("");
  expect(takePeekDraft("#MYARC-FEEDBACK", 2000)).toBe("Found a bug in Dia import");
  expect(peekSavedDraft(2000)).toBeNull();
  expect(takePeekDraft("#myarc-feedback", 2000)).toBe("");

  savePeekDraft("#myarc-feedback", "Stale draft", 1000);
  expect(peekSavedDraft(1000 + 61 * 60_000)).toBeNull();
  expect(takePeekDraft("#myarc-feedback", 1000 + 61 * 60_000)).toBe("");
});

test("oauthProviders reflects configured env vars and /auth/oauth redirects with a state cookie", async () => {
  expect(oauthProviders()).toEqual({ github: false, google: false });

  process.env.SLIRC_GITHUB_OAUTH_CLIENT_ID = "gh-id";
  process.env.SLIRC_GITHUB_OAUTH_CLIENT_SECRET = "gh-secret";
  expect(oauthProviders()).toEqual({ github: true, google: false });

  const res = await oauth.request("https://chat.example.com/auth/oauth/github?next=%2F%23myarc-feedback");
  expect(res.status).toBe(302);
  const location = res.headers.get("location") || "";
  expect(location).toStartWith("https://github.com/login/oauth/authorize?");
  expect(location).toContain("client_id=gh-id");
  const cookie = res.headers.get("set-cookie") || "";
  expect(cookie).toContain("slirc_oauth_state=");
  expect(decodeURIComponent(cookie)).toContain(`"next":"/#myarc-feedback"`);

  const bad = await oauth.request("https://chat.example.com/auth/oauth/unknown");
  expect(bad.status).toBe(404);
});

async function until(check: () => boolean): Promise<void> {
  for (let i = 0; i < 100 && !check(); i += 1) await new Promise((resolve) => setTimeout(resolve, 5));
  if (!check()) throw new Error("condition never held");
}

function peekUi() {
  return {
    peekGroup: null, channelGroups: [], peekRoom: "", peekSignIn: false, peekPending: false, peekDraft: "",
    peekError: "", peekCancel: () => {},
    authenticated: false, booting: false, messages: [], reactions: {}, embeds: {}, avatarVersions: {},
    channel: "", direct: false, roomLabel: "", currentConversationId: "", openRooms: {}, activeThread: null, sendReason: "",
  };
}

function peekView() {
  const ui = peekUi();
  const view = createPeekView({
    ui: ui as never,
    polls: { prime: () => {} },
    scrollToBottom: () => {},
    nextTick: (callback) => callback(),
    signedInBefore: () => false,
  });
  ui.peekRoom = "#myarc-feedback";
  return { ui, view };
}

test("only an explicit submit keeps a peek draft; cancelling or signing in directly posts nothing", () => {
  const { ui, view } = peekView();

  // 351 bytes on one line: caught here, before the sign-in round trip.
  ui.peekDraft = "x".repeat(351);
  view.submitDraft();
  expect(ui.peekError).toContain("Max 350 bytes");
  expect(ui.peekSignIn).toBe(false);
  expect(peekSavedDraft()).toBeNull();

  // A submitted draft waits for the verified session.
  ui.peekDraft = "Found a bug in Dia import";
  view.submitDraft();
  expect(ui.peekError).toBe("");
  expect(ui.peekSignIn).toBe(true);
  expect(peekSavedDraft()?.text).toBe("Found a bug in Dia import");

  // Keep reading and Escape cancel it, and the text stays theirs to edit.
  view.keepReading();
  expect(peekSavedDraft()).toBeNull();
  expect(ui.peekDraft).toBe("Found a bug in Dia import");

  view.submitDraft();
  ui.peekCancel();
  expect(peekSavedDraft()).toBeNull();
  expect(ui.peekSignIn).toBe(false);

  // The Guest row, a control, a keystroke: sign-in without a submit is not a pending post.
  view.submitDraft();
  view.signIn();
  expect(peekSavedDraft()).toBeNull();
  expect(ui.peekDraft).toBe("Found a bug in Dia import");

  // Clearing the composer cancels it too.
  view.submitDraft();
  view.cancelDraft();
  expect(peekSavedDraft()).toBeNull();
});

test("a peek draft the room refuses, or that fails to save, goes back to the composer instead of vanishing", async () => {
  const { createOutboxSync } = await import("../client/core/outbox-sync.ts");
  const conversation = { conversationId: "room:#myarc-feedback", kind: "room", wireTarget: "#myarc-feedback" } as never;
  const edits: string[] = [];
  const enqueued: string[] = [];
  let enqueueFails = false;
  const ui = { composer: "", error: "", note: "", pendingThread: null, phase: "", readyVersion: 0, sendEnabled: true, sendOwner: false, sendReason: "", threads: [] };
  const state = {
    authorized: [conversation], bridge: { enabled: new Set(["draft/multiline"]) }, capsOk: true,
    composer: { edit: (text: string) => { edits.push(text); } },
    currentScope: "scope", db: null, directories: new Map(),
    outbox: { notifyReady: async () => {}, enqueueText: async (queued: { operation: { text: string } }) => { if (enqueueFails) throw new Error("db down"); enqueued.push(queued.operation.text); } },
    roomId: "room:#myarc-feedback", scope: { instance: "https://slirc.test", accountId: "a", account: "alice" },
    serverMarkers: new Map(), signingOut: false, socket: null, stopped: false, suspended: false, sync: null,
  };
  const idle = { reset: () => {}, check: async () => {}, load: async () => {}, observe: () => {}, observeMessage: () => {}, clear: () => {} };
  const sync = createOutboxSync({
    state, ui, instance: "https://slirc.test",
    connectionNotice: () => idle, autoRefresh: () => idle, welcome: () => idle, people: () => ({}),
    typing: () => idle, reminderNotice: () => idle,
    seedReadMarker: async () => {}, scheduleMarkRead: () => {}, applyServerMarker: async () => {},
    drainWelcome: async () => {}, forgetThread: () => {}, resetReconnectBackoff: () => {},
  } as never);

  savePeekDraft("#myarc-feedback", "x".repeat(351));
  sync.hooks().onReady(conversation);
  await until(() => edits.length === 1);
  expect(edits[0]).toHaveLength(351);
  expect(ui.composer).toBe(edits[0]);
  expect(ui.error).toContain("Max 350 bytes");
  expect(peekSavedDraft()).toBeNull();

  // A rejected durable write keeps the text too, and never retries on its own.
  enqueueFails = true;
  savePeekDraft("#myarc-feedback", "hello");
  sync.hooks().onReady(conversation);
  await until(() => edits.length === 2);
  expect(edits[1]).toBe("hello");
  expect(enqueued).toEqual([]);
  expect(peekSavedDraft()).toBeNull();

  // An accepted draft queues once and leaves the composer alone.
  enqueueFails = false;
  savePeekDraft("#myarc-feedback", "shipped");
  sync.hooks().onReady(conversation);
  await until(() => enqueued.length === 1);
  expect(enqueued).toEqual(["shipped"]);
  expect(edits).toHaveLength(2);
  expect(peekSavedDraft()).toBeNull();
});

test("overlapping readiness events enqueue a peek draft once, and a failing draft write keeps the peek copy", async () => {
  const { createOutboxSync } = await import("../client/core/outbox-sync.ts");
  const conversation = { conversationId: "room:#myarc-feedback", kind: "room", wireTarget: "#myarc-feedback" } as never;
  const enqueued: string[] = [];
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const ui = { composer: "", error: "", note: "", pendingThread: null, phase: "", readyVersion: 0, sendEnabled: true, sendOwner: false, sendReason: "", threads: [] };
  const state = {
    authorized: [conversation], bridge: { enabled: new Set(["draft/multiline"]) }, capsOk: true,
    composer: null, currentScope: "scope",
    db: { drafts: { put: async () => { throw new Error("quota"); } } }, directories: new Map(),
    // A slow durable write: both readiness events race while it is in flight.
    outbox: { notifyReady: async () => {}, enqueueText: async (queued: { operation: { text: string } }) => { enqueued.push(queued.operation.text); await gate; } },
    roomId: "room:#other", scope: { instance: "https://slirc.test", accountId: "a", account: "alice" },
    serverMarkers: new Map(), signingOut: false, socket: null, stopped: false, suspended: false, sync: null,
  };
  const idle = { reset: () => {}, check: async () => {}, load: async () => {}, observe: () => {}, observeMessage: () => {}, clear: () => {} };
  const sync = createOutboxSync({
    state, ui, instance: "https://slirc.test",
    connectionNotice: () => idle, autoRefresh: () => idle, welcome: () => idle, people: () => ({}),
    typing: () => idle, reminderNotice: () => idle,
    seedReadMarker: async () => {}, scheduleMarkRead: () => {}, applyServerMarker: async () => {},
    drainWelcome: async () => {}, forgetThread: () => {}, resetReconnectBackoff: () => {},
  } as never);

  savePeekDraft("#myarc-feedback", "shipped once");
  sync.hooks().onReady(conversation);
  sync.hooks().onReady(conversation); // second flush must find the first already in flight
  await until(() => enqueued.length === 1);
  release();
  await until(() => peekSavedDraft() === null);
  expect(enqueued).toEqual(["shipped once"]);

  // A device write that fails while the enqueue failed keeps the peek copy: nothing is lost.
  state.outbox.enqueueText = async () => { throw new Error("db down"); };
  state.composer = { edit: () => {} };
  savePeekDraft("#myarc-feedback", "keep me");
  sync.hooks().onReady(conversation);
  await until(() => ui.error.includes("not posted"));
  expect(peekSavedDraft()?.text).toBe("keep me");
  expect(ui.error).toContain("still in the message box");
});
