// Call window behavior: calls open in a separate popup window; the header button asks before
// starting, while /call and Join on a call card open directly.
import { describe, expect, test } from "bun:test";
import { CALL_WINDOW_FEATURES, createCallPanel } from "@client/call-panel.ts";

const MIRO = "https://p2p.mirotalk.com/join/w-dm-aaaa0000";

function setup() {
  const opened: string[] = [];
  const started: string[] = [];
  const panel = createCallPanel((value) => value, {
    title: () => "Ada",
    openWindow: (url) => { opened.push(url); },
    start: async (topic) => { started.push(topic); panel.open(MIRO); },
    nextTick: () => {},
    place: () => {},
    focusConfirm: () => {},
  });
  return { panel, opened, started };
}

describe("call window", () => {
  test("popup window features isolate the window and drop opener/referrer", () => {
    const parts = CALL_WINDOW_FEATURES.split(",");
    expect(parts).toContain("popup");
    expect(parts).toContain("noopener");
    expect(parts).toContain("noreferrer");
  });

  test("Join opens the link in a separate window", () => {
    const { panel, opened } = setup();
    panel.open(MIRO);
    panel.open("https://meet.ffmuc.net/w-dm-1");
    expect(opened).toEqual([MIRO, "https://meet.ffmuc.net/w-dm-1"]);
  });

  test("the header button asks; Start call starts, Cancel does nothing", () => {
    const { panel, opened, started } = setup();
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
    expect(opened).toEqual([MIRO]);
  });

  test("Join while the start question is open closes the question", () => {
    const { panel, opened } = setup();
    panel.askStart({} as HTMLElement);
    panel.open(MIRO);
    expect(panel.ask).toBe("");
    expect(opened).toEqual([MIRO]);
  });

  test("/call skips the start question and opens directly", () => {
    const { panel, opened, started } = setup();
    panel.command("standup");
    expect(panel.ask).toBe("");
    expect(started).toEqual(["standup"]);
    expect(opened).toEqual([MIRO]);
  });
});
