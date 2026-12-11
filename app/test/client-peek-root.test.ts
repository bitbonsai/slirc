// Signed-out bare root: the peek reads #open-chat only when /auth/me says this is the public
// playground. peek.ts reads the address when it loads, so each case sets it and imports a fresh copy.
// One file per process.
import { expect, test } from "bun:test";

function at(url: string): void {
  const location = new URL(url);
  Object.assign(globalThis, {
    location,
    window: new EventTarget(),
    document: Object.assign(new EventTarget(), { hidden: false, activeElement: null, querySelector: () => null }),
  });
}

let copies = 0;
async function view(playground: boolean, openRoom?: string) {
  const { createPeekView } = await import(`../client/peek.ts?copy=${++copies}`);
  const fetched: string[] = [];
  const ui: any = { peekRoom: "", peekSignIn: false, peekPending: false, authenticated: false, booting: false, messages: [], reactions: {}, embeds: {}, avatarVersions: {}, channel: "", direct: false, roomLabel: "", currentConversationId: null, openRooms: {}, activeThread: null, sendReason: "" };
  const opened: string[] = [];
  const channel = openRoom || "#open-chat";
  const peek = createPeekView({
    ui, polls: { prime() {} }, scrollToBottom() {}, nextTick: (callback: () => void) => callback(), signedInBefore: () => false,
    openRoom: (room: string) => opened.push(room),
    fetcher: (async (input: string | URL | Request) => { fetched.push(String(input)); return Response.json({ channel, messages: [] }); }) as typeof fetch,
  });
  peek.start();
  peek.signedOut(playground, openRoom);
  await new Promise((resolve) => setTimeout(resolve, 10));
  peek.stop();
  return { fetched, ui, opened };
}

test("on the public playground the signed-out root reads the room; a private workspace keeps the sign-in card", async () => {
  at("https://peek.test/");
  const open = await view(true);
  expect(open.fetched).toEqual(["/api/peek/open-chat"]);
  // The root becomes the room's screen, so a phone leaves the account-only Home tab.
  expect(open.opened).toEqual(["#open-chat"]);
  const closed = await view(false);
  expect(closed.fetched).toEqual([]);
  expect(closed.ui.peekPending).toBe(false);
  expect(closed.opened).toEqual([]);
});

test("a root carrying a pairing code or a failed magic link keeps the sign-in card", async () => {
  for (const url of ["https://peek.test/?pair=123456", "https://peek.test/?login=invalid"]) {
    at(url);
    const { createPeekView } = await import(`../client/peek.ts?copy=${++copies}`);
    // The router drops the code from the address before /auth/me answers; the load-time read still holds.
    at("https://peek.test/");
    const fetched: string[] = [];
    const ui: any = { peekRoom: "", authenticated: false, embeds: {} };
    const peek = createPeekView({ ui, polls: { prime() {} }, scrollToBottom() {}, nextTick: (callback: () => void) => callback(), signedInBefore: () => false,
      fetcher: (async (input: string | URL | Request) => { fetched.push(String(input)); return Response.json({}); }) as typeof fetch });
    peek.signedOut(true);
    await new Promise((resolve) => setTimeout(resolve, 10));
    peek.stop();
    expect(fetched).toEqual([]);
  }
});

test("a custom openRoom (#feedback) peeks from /, /feedback and /#feedback without touching #open-chat", async () => {
  at("https://myarc.test/");
  const fromRoot = await view(true, "#feedback");
  expect(fromRoot.fetched).toEqual(["/api/peek/feedback"]);
  expect(fromRoot.opened).toEqual(["#feedback"]);

  at("https://myarc.test/feedback");
  const fromPath = await view(true, "#feedback");
  expect(fromPath.fetched).toEqual(["/api/peek/feedback"]);
  expect(fromPath.opened).toEqual(["#feedback"]);

  at("https://myarc.test/#feedback");
  const fromHash = await view(true, "#feedback");
  expect(fromHash.fetched).toEqual(["/api/peek/feedback"]);
});

test("signed-out /#<slug>-general reads the group and switches between project channels without login", async () => {
  at("https://peek.test/#myarc-general");
  const { createPeekView } = await import(`../client/peek.ts?copy=${++copies}`);
  const fetched: string[] = [];
  const opened: string[] = [];
  const group = {
    slug: "myarc", name: "myarc", description: "", repo: "bitbonsai/myarc", website: "", iconUrl: "", readmeVersion: 0, preview: "#myarc-general",
    channels: [
      { channel: "#myarc-general", name: "general", heading: "", link: "" },
      { channel: "#myarc-feedback", name: "feedback", heading: "Ideas", link: "" },
    ],
  };
  const ui: any = { peekGroup: null, channelGroups: [], peekRoom: "", peekSignIn: false, peekPending: false, authenticated: false, booting: false, messages: [], reactions: {}, embeds: {}, avatarVersions: {}, channel: "", direct: false, roomLabel: "", currentConversationId: null, openRooms: {}, activeThread: null, sendReason: "" };
  const peek = createPeekView({
    ui, polls: { prime() {} }, scrollToBottom() {}, nextTick: (callback: () => void) => callback(), signedInBefore: () => false,
    openRoom: (room: string) => opened.push(room),
    fetcher: (async (input: string | URL | Request) => {
      const url = String(input);
      fetched.push(url);
      if (url === "/api/groups/myarc/public") return Response.json({ group });
      if (url === "/api/peek/myarc-feedback") return Response.json({ channel: "#myarc-feedback", messages: [{ id: "m2", time: "2026-12-02T15:01:00.000Z", nick: "ben", text: "feedback!" }], group });
      return Response.json({ channel: "#myarc-general", messages: [{ id: "m1", time: "2026-12-02T15:00:00.000Z", nick: "ada", text: "hi" }], group });
    }) as typeof fetch,
  });
  peek.start();
  peek.signedOut(true, "#open-chat");
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(fetched).toEqual(["/api/groups/myarc/public", "/api/peek/myarc-general"]);
  expect(opened).toEqual(["#myarc-general"]);
  expect(ui.peekRoom).toBe("#myarc-general");
  expect(ui.peekSignIn).toBe(false);

  peek.selectChannel("#myarc-feedback");
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(fetched).toEqual(["/api/groups/myarc/public", "/api/peek/myarc-general", "/api/peek/myarc-feedback"]);
  expect(ui.peekRoom).toBe("#myarc-feedback");
  expect(ui.channel).toBe("#myarc-feedback");
  expect(ui.messages.map((m: any) => m.text)).toEqual(["feedback!"]);
  expect(ui.peekSignIn).toBe(false);

  // Switching back uses the cached messages without another fetch right away.
  peek.selectChannel("#myarc-general");
  expect(ui.peekRoom).toBe("#myarc-general");
  expect(ui.messages.map((m: any) => m.text)).toEqual(["hi"]);
  expect(fetched).toEqual(["/api/groups/myarc/public", "/api/peek/myarc-general", "/api/peek/myarc-feedback"]);

  // Trying to post opens sign-in.
  peek.signIn();
  expect(ui.peekSignIn).toBe(true);
  peek.stop();
});

test("signed-out direct link to another project channel (/#<slug>-feedback) loads that channel and its project", async () => {
  at("https://peek.test/#myarc-feedback");
  const { createPeekView } = await import(`../client/peek.ts?copy=${++copies}`);
  const fetched: string[] = [];
  const opened: string[] = [];
  const group = {
    slug: "myarc", name: "myarc", description: "", repo: "bitbonsai/myarc", website: "", iconUrl: "", readmeVersion: 0, preview: "#myarc-general",
    channels: [
      { channel: "#myarc-general", name: "general", heading: "", link: "" },
      { channel: "#myarc-feedback", name: "feedback", heading: "Ideas", link: "" },
    ],
  };
  const ui: any = { peekGroup: null, channelGroups: [], peekRoom: "", peekSignIn: false, peekPending: false, authenticated: false, booting: false, messages: [], reactions: {}, embeds: {}, avatarVersions: {}, channel: "", direct: false, roomLabel: "", currentConversationId: null, openRooms: {}, activeThread: null, sendReason: "" };
  const peek = createPeekView({
    ui, polls: { prime() {} }, scrollToBottom() {}, nextTick: (callback: () => void) => callback(), signedInBefore: () => false,
    openRoom: (room: string) => opened.push(room),
    fetcher: (async (input: string | URL | Request) => {
      const url = String(input);
      fetched.push(url);
      if (url === "/api/peek/myarc-feedback") return Response.json({ channel: "#myarc-feedback", messages: [{ id: "m2", time: "2026-12-02T15:01:00.000Z", nick: "ben", text: "direct!" }], group });
      return Response.json({ error: "not found" }, { status: 404 });
    }) as typeof fetch,
  });
  peek.start();
  peek.signedOut(true, "#open-chat");
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(fetched).toEqual(["/api/peek/myarc-feedback"]);
  expect(opened).toEqual(["#myarc-feedback"]);
  expect(ui.peekRoom).toBe("#myarc-feedback");
  expect(ui.peekGroup?.slug).toBe("myarc");
  expect(ui.peekGroup?.channels.map((c: any) => c.name)).toEqual(["general", "feedback"]);
  expect(ui.peekSignIn).toBe(false);
  peek.stop();
});

test("channelHashPath also reads /?room=%23channel&msg=… deep links", async () => {
  const { channelHashPath } = await import("../client/peek.ts");
  expect(channelHashPath("/", "", "?room=%23myarc-feedback&msg=k6dsehiazs5edpah7emtjimjqs")).toBe("myarc-feedback");
  expect(channelHashPath("/", "", "?room=not-a-channel")).toBe("");
});
