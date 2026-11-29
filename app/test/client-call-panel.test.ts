// The call panel's choices: which links open in the panel and which in a new tab, and that nothing
// starts, switches or ends a call without asking first (except Leave and /call, which are the intent).
import { describe, expect, test } from "bun:test";
import { callOpenAction, createCallPanel } from "@client/call-panel.ts";

const MIRO = "https://p2p.mirotalk.com/join/w-dm-aaaa0000";
const OTHER = "https://p2p.mirotalk.com/join/w-dm-bbbb1111";

function setup(nextOpensInPanel = true) {
  let conversation = "dm-ada";
  const tabs: string[] = [];
  const started: string[] = [];
  let room = 0;
  const panel = createCallPanel((value) => value, {
    conversationId: () => conversation,
    title: () => "Ada",
    nextOpensInPanel: () => nextOpensInPanel,
    openTab: (url) => { tabs.push(url); },
    start: async (topic) => { started.push(topic); panel.open(room++ ? `${OTHER}-${room}` : MIRO); },
    nextTick: () => {},
    place: () => {},
    headerButton: () => undefined,
    focusConfirm: () => {},
  });
  return { panel, tabs, started, go: (id: string) => { conversation = id; } };
}

describe("open in panel or new tab", () => {
  test("framable links open the panel; the rest a new tab", () => {
    expect(callOpenAction(MIRO, null)).toBe("panel");
    expect(callOpenAction("https://meet.livekit.io/rooms/w-dm-1", null)).toBe("panel");
    expect(callOpenAction("https://meet.ffmuc.net/w-dm-1", null)).toBe("tab");
    expect(callOpenAction("https://meet.google.com/new", null)).toBe("tab");
    expect(callOpenAction("https://meet.example.com/w-dm-1", null)).toBe("tab");
  });

  test("the same call shows again; another one asks first; a tab never replaces the call", () => {
    const current = { url: MIRO, name: "Ada", shownFor: "" };
    expect(callOpenAction(MIRO, current)).toBe("show");
    expect(callOpenAction(OTHER, current)).toBe("switch");
    expect(callOpenAction("https://meet.google.com/new", current)).toBe("tab");
  });

  test("Join on a non-framable card opens a tab and no panel", () => {
    const { panel, tabs } = setup();
    panel.open("https://meet.ffmuc.net/w-dm-1");
    expect(tabs).toEqual(["https://meet.ffmuc.net/w-dm-1"]);
    expect(panel.active).toBeNull();
  });
});

describe("confirmations", () => {
  test("the header button asks; Start call starts, Cancel does nothing", () => {
    const { panel, started } = setup();
    panel.askStart({} as HTMLElement);
    expect(panel.ask).toBe("start");
    expect(panel.askName).toBe("Ada");
    expect(started).toEqual([]);
    panel.cancel(false);
    expect(panel.ask).toBe("");
    expect(started).toEqual([]);
    panel.askStart({} as HTMLElement);
    panel.confirm();
    expect(started).toEqual([""]);
    expect(panel.active).toMatchObject({ url: MIRO, name: "Ada", shownFor: "dm-ada" });
  });

  test("Join while the start question is open closes the question", () => {
    const { panel } = setup();
    panel.askStart({} as HTMLElement);
    panel.open(MIRO);
    expect(panel.ask).toBe("");
    expect(panel.active).toMatchObject({ url: MIRO });
  });

  test("/call skips the question when no call is open", () => {
    const { panel, started } = setup();
    panel.command("standup");
    expect(panel.ask).toBe("");
    expect(started).toEqual(["standup"]);
  });

  test("a second call asks to leave the first", () => {
    const { panel, started } = setup();
    panel.open(MIRO);
    panel.command("again");
    expect(panel.ask).toBe("switch");
    expect(panel.askName).toBe("Ada");
    expect(started).toEqual([]);
    panel.confirm();
    expect(started).toEqual(["again"]);
    // One question per switch: the new call's own link doesn't ask again.
    expect(panel.ask).toBe("");
    expect(panel.active?.url).toBe(MIRO);
    panel.open(OTHER);
    expect(panel.ask).toBe("switch");
    expect(panel.active?.url).toBe(MIRO);
    panel.confirm();
    expect(panel.active?.url).toBe(OTHER);
  });

  test("starting a new-tab call while in a panel call doesn't ask", () => {
    const { panel } = setup(false);
    panel.open(MIRO);
    panel.askStart({} as HTMLElement);
    expect(panel.ask).toBe("start");
  });

  test("Leave asks nothing; the X asks, and Stay keeps the call", () => {
    const { panel } = setup();
    panel.open(MIRO);
    panel.askClose({} as HTMLElement);
    expect(panel.ask).toBe("close");
    panel.cancel(false);
    expect(panel.active?.url).toBe(MIRO);
    panel.askClose({} as HTMLElement);
    panel.confirm();
    expect(panel.active).toBeNull();
    panel.open(MIRO);
    panel.leave();
    expect(panel.active).toBeNull();
    expect(panel.ask).toBe("");
  });
});

describe("moving around", () => {
  test("another conversation hides the panel and shows the pill; the pill brings it back", () => {
    const { panel, go } = setup();
    panel.open(MIRO);
    expect([panel.shown(), panel.pill()]).toEqual([true, false]);
    go("room-general");
    expect([panel.shown(), panel.pill()]).toEqual([false, true]);
    panel.show();
    expect([panel.shown(), panel.pill()]).toEqual([true, false]);
    panel.hide();
    expect(panel.pill()).toBe(true);
  });

  test("Open in browser hands the call to a tab and leaves the panel", () => {
    const { panel, tabs } = setup();
    panel.open(MIRO);
    panel.openInBrowser();
    expect(tabs).toEqual([MIRO]);
    expect(panel.active).toBeNull();
  });
});
