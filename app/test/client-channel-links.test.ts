// #channel mentions and channel URLs: rendered as in-app channel chips when the reader has them,
// both in messages and in the composer; plain text otherwise.
import { expect, test } from "bun:test";
import { createClientState } from "@client/client-state.ts";
import { createComposerEditor } from "@client/composer-editor.ts";
import { channelCandidates, channelToken } from "@client/mentions.ts";
import { channelPickerComponent } from "@client/composer-pickers.ts";

const { channelLinks, displaySegments, textSegments } = await import("@client/render.ts");
const { parseRoute } = await import("@client/navigation.ts");

const origin = "https://app.slirc.test";
const mine = new Set(["#general", "#open-chat", "#myarc-feedback", "#dev", "#dev-open"]);
const canOpen = (channel: string) => mine.has(channel);
const shown = (text: string, resolve: (channel: string) => boolean | string | null = canOpen) =>
  displaySegments(text, (part) => channelLinks(textSegments(part), resolve, origin));

test("a channel the reader has becomes an in-app channel chip", () => {
  const [before, link, after, second] = shown("see #General, then #open-chat.");
  expect(before).toEqual({ text: "see " });
  expect(link).toMatchObject({ text: "general", chip: "#general", href: `${origin}/#general`, route: true, raw: "#General" });
  expect(parseRoute(link!.href!, origin)).toMatchObject({ kind: "room", room: "#general" });
  expect(after).toEqual({ text: ", then " });
  expect(second).toMatchObject({ text: "open-chat", chip: "#open-chat", href: `${origin}/#open-chat`, route: true, raw: "#open-chat" });
});

test("a project short-name mention like #feedback resolves to its canonical channel chip", () => {
  const resolve = (channel: string) => mine.has(channel) ? channel : channel === "#feedback" ? "#myarc-feedback" : null;
  const [before, chip, after] = shown("same on #feedback channel", resolve);
  expect(before).toEqual({ text: "same on " });
  expect(chip).toMatchObject({ text: "myarc-feedback", chip: "#myarc-feedback", href: `${origin}/#myarc-feedback`, route: true, raw: "#feedback" });
  expect(parseRoute(chip!.href!, origin)).toMatchObject({ kind: "room", room: "#myarc-feedback" });
  expect(after).toEqual({ text: " channel" });
  // A bare URL must match the exact channel in its hash, not a group short name.
  const urlSegments = shown("https://app.slirc.test/#feedback", resolve);
  expect(urlSegments.some((segment) => segment.chip)).toBe(false);
});

test("a channel the reader lacks, or that does not exist, stays plain text", () => {
  const segments = shown("job board in #jobs and #secret-ops");
  expect(segments.some((segment) => segment.href || segment.channel || segment.chip)).toBe(false);
  expect(segments.map((segment) => segment.text).join("")).toBe("job board in #jobs and #secret-ops");
});

test("hashes that are not channel mentions are left alone", () => {
  for (const text of ["C# rocks", "issue #12", "# heading", "`#general`", "a##general", "x@y#general", "slirc.test/#general"]) {
    expect(shown(text).some((segment) => segment.route || segment.chip)).toBe(false);
  }
  // A full link elsewhere keeps being the link it was, not a channel mention inside it.
  expect(shown("https://elsewhere.test/#general")).toEqual([{ text: "https://elsewhere.test/#general", href: "https://elsewhere.test/#general", raw: "https://elsewhere.test/#general", sourceStart: 0 }]);
});

test("a link to a channel here shows as a chip with the channel's name, and opens it in the app", () => {
  const [before, chip, after] = shown("feedback goes to https://app.slirc.test/#General please");
  expect(before).toEqual({ text: "feedback goes to " });
  expect(chip).toMatchObject({ text: "general", chip: "#general", href: `${origin}/#general`, route: true, raw: `${origin}/#General` });
  expect(parseRoute(chip!.href!, origin)).toMatchObject({ kind: "room", room: "#general" });
  expect(after).toEqual({ text: " please" });
});

test("a channel link on another origin, to a channel the reader lacks, or with a path stays a plain link", () => {
  for (const text of ["https://other.slirc.test/#general", "http://app.slirc.test/#general", "https://app.slirc.test/#jobs", "https://app.slirc.test/#secret-ops", "https://app.slirc.test/g/#general", "https://app.slirc.test/?x=1#general", "https://app.slirc.test/#general/123"]) {
    const segments = shown(text);
    expect(segments.some((segment) => segment.chip)).toBe(false);
    expect(segments.map((segment) => segment.text).join("")).toBe(text);
  }
  // Written as a Markdown link, the author's own words stay.
  expect(shown("[the board](https://app.slirc.test/#general)")[0]).not.toHaveProperty("chip");
});

test("composer displayOffsetAtSource maps caret across #channel and short-name chips", () => {
  const resolve = (channel: string) => mine.has(channel) ? channel : channel === "#feedback" ? "#myarc-feedback" : null;
  const editor = createComposerEditor((value) => value, {
    core: createClientState(true, false),
    nextTick: async () => {},
    draftComposer: () => null,
    roomId: () => null,
    rememberText() {},
    updateDraftNavigation() {},
    send: async () => {},
    cancelEdit() {},
    chooseCommand() {},
    closeGiphy() {},
    moveGiphy() {},
    onChatScroll() {},
    scrollToBottom() {},
    coarse: false,
    giphy: { giphyOpen: false, giphyResults: [], giphyError: "" },
    emoji: { isOpen: () => false, move() {}, dismiss() {}, choose() {}, reset() {}, syncCaret() {}, arm() {}, cancel() {} },
    onActivity() {},
    onBlur() {},
    resolveChannel: resolve,
    channelIcon: (channel) => channel === "#myarc-feedback" ? "/api/groups/myarc/icon" : "",
    origin,
  });

  // "see #general please": "#general" (8) renders as "general" (7).
  expect(editor.displayOffsetAtSource("see #general please", 12)).toBe(11);
  expect(editor.displayOffsetAtSource("see #general please", 19)).toBe(18);
  // "same on #feedback channel": "#feedback" (9) expands to "myarc-feedback" (14).
  expect(editor.displayOffsetAtSource("same on #feedback channel", 17)).toBe(22);
  expect(editor.displayOffsetAtSource("same on #feedback channel", 25)).toBe(30);
});

test("#channel autocomplete matches wire names and project short names, preferring the active project", () => {
  expect(channelToken("testing #demo-")).toEqual({ query: "demo-", start: 8 });
  expect(channelToken("testing #")).toEqual({ query: "", start: 8 });
  expect(channelToken("testing #dev-open and more", 17)).toEqual({ query: "dev-open", start: 8 });
  expect(channelToken("C# rocks")).toBeNull();
  expect(channelToken("see #dev-open ")).toBeNull();

  const list = [
    { wireTarget: "#general", label: "", activeGroup: false },
    { wireTarget: "#slirc-feedback", label: "feedback", activeGroup: false },
    { wireTarget: "#myarc-feedback", label: "feedback", activeGroup: true },
    { wireTarget: "#dev-open", label: "", activeGroup: false },
    { wireTarget: "#dev-test", label: "", activeGroup: false },
  ];
  expect(channelCandidates("feed", list).map((row) => row.wireTarget)).toEqual(["#myarc-feedback", "#slirc-feedback"]);
  expect(channelCandidates("dev-", list).map((row) => row.wireTarget)).toEqual(["#dev-open", "#dev-test"]);

  const picker = Object.assign(channelPickerComponent(), {
    composer: "see #dev-o",
    emoji: { caret: 10 },
    mentionableChannels: () => list,
  });
  expect((picker as any).matches().map((row: any) => row.wireTarget)).toEqual(["#dev-open"]);
  // Once the typed token is already the sole exact match, close so Enter sends instead of re-picking.
  (picker as any).composer = "see #dev-open";
  (picker as any).emoji.caret = 13;
  expect((picker as any).matches()).toEqual([]);
});
