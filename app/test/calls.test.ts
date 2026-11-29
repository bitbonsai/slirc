// Calls in DMs: provider presets, custom URL checks, room names without nicks, and what /call does
// in a DM, a group DM, a channel, and with calls off.
import { describe, expect, test } from "bun:test";
import { CALL_PROVIDERS, FRAMABLE_CALL_ORIGINS, callOpensInPanel, parseCallMessage, callMessage, callRoom, callUrl, callsConfig, cleanCallSettings, cleanCallsConfig, customCallUrlError, startCall } from "../shared/calls.ts";
import { slashCommand } from "@client/commands.ts";
import { HELP_TOPICS } from "@client/help.ts";

describe("presets", () => {
  test("default is MiroTalk P2P, marked recommended", () => {
    expect(cleanCallSettings(null)).toEqual({ provider: "mirotalk", customUrl: "" });
    expect(callsConfig(cleanCallSettings(null))).toEqual({ enabled: true, provider: "mirotalk", label: "MiroTalk P2P", template: "https://p2p.mirotalk.com/join/{room}" });
    expect(CALL_PROVIDERS.filter((item) => item.recommended).map((item) => item.id)).toEqual(["mirotalk"]);
  });

  test("each preset maps to its template; off disables", () => {
    expect(callsConfig({ provider: "jitsi-ffmuc", customUrl: "" }).template).toBe("https://meet.ffmuc.net/{room}");
    expect(callsConfig({ provider: "livekit", customUrl: "" }).template).toBe("https://meet.livekit.io/rooms/{room}");
    expect(callsConfig({ provider: "google-meet", customUrl: "" }).template).toBe("https://meet.google.com/new");
    expect(callsConfig({ provider: "off", customUrl: "" }).enabled).toBe(false);
    expect(callsConfig({ provider: "custom", customUrl: "https://meet.example.com/{room}" })).toMatchObject({ enabled: true, template: "https://meet.example.com/{room}" });
  });

  test("an unknown provider falls back to the default", () => {
    expect(cleanCallSettings({ provider: "zoom" })).toEqual({ provider: "mirotalk", customUrl: "" });
  });
});

describe("custom URL", () => {
  test("accepts https with or without {room}", () => {
    expect(customCallUrlError("https://meet.example.com/{room}")).toBe("");
    expect(customCallUrlError("https://meet.example.com/fixed-room")).toBe("");
  });

  test("rejects other schemes, credentials, whitespace, control characters, bad hosts and long URLs", () => {
    for (const bad of [
      "", "http://meet.example.com/{room}", "javascript:alert(1)", "data:text/html,hi", "ftp://meet.example.com",
      "https://user:pass@meet.example.com/{room}", "https://user@meet.example.com/",
      "https://meet.example.com/a b", "https://meet.example.com/\x00", "https://meet.example.com/a\nb",
      "https://bad_host!.com/", "https://", "https:meet.example.com",
      "https://meet.example.com/" + "a".repeat(240),
    ]) expect(customCallUrlError(bad)).not.toBe("");
  });

  test("a stored custom provider with a bad URL never reaches the client", () => {
    expect(cleanCallSettings({ provider: "custom", customUrl: "http://x.test" })).toEqual({ provider: "mirotalk", customUrl: "" });
    expect(cleanCallsConfig({ enabled: true, provider: "custom", label: "Custom URL", template: "javascript:alert(1)" }).enabled).toBe(false);
  });
});

describe("room and message", () => {
  test("room is <workspace>-dm-<8 hex> and holds no nick", () => {
    const room = callRoom("Ai-Guild", "a4f9c21e");
    expect(room).toBe("ai-guild-dm-a4f9c21e");
    expect(room).toMatch(/^[a-z0-9-]{1,64}$/);
    const result = startCall(callsConfig(cleanCallSettings(null)), "dm", "slirc", "4c12e90b");
    expect(result).toEqual({ url: "https://p2p.mirotalk.com/join/slirc-dm-4c12e90b", text: "Started a call: https://p2p.mirotalk.com/join/slirc-dm-4c12e90b" });
    for (const nick of ["ada", "bitbonsai"]) expect(JSON.stringify(result)).not.toContain(nick);
  });

  test("odd workspace names still give a short safe slug", () => {
    expect(callRoom("", "00000000")).toBe("slirc-dm-00000000");
    expect(callRoom("My Team!!", "ABCDEF12")).toBe("my-team-dm-abcdef12");
    expect(callRoom("x".repeat(100), "12345678").length).toBeLessThanOrEqual(64);
  });

  test("a template without {room} is used as is", () => {
    expect(callUrl("https://meet.google.com/new", "slirc-dm-12345678")).toBe("https://meet.google.com/new");
  });

  test("a topic goes in parentheses on one line", () => {
    expect(callMessage("https://x.test/r", "standup")).toBe("Started a call (standup): https://x.test/r");
    expect(callMessage("https://x.test/r", "a\r\nPRIVMSG #x :hi")).toBe("Started a call (a PRIVMSG #x :hi): https://x.test/r");
  });
});

describe("/call", () => {
  const on = callsConfig({ provider: "mirotalk", customUrl: "" });

  test("works in DMs and group DMs", () => {
    expect(startCall(on, "dm", "slirc", "12345678", "standup")).toMatchObject({ text: expect.stringMatching(/^Started a call \(standup\): https:\/\/p2p\.mirotalk\.com\/join\/slirc-dm-12345678$/) });
    expect(startCall(on, "group", "slirc", "12345678")).toHaveProperty("url");
  });

  test("channels and no conversation get a local notice", () => {
    expect(startCall(on, "channel", "slirc", "12345678")).toEqual({ notice: "Calls are only available in DMs." });
    expect(startCall(on, "none", "slirc", "12345678")).toEqual({ notice: "Calls are only available in DMs." });
  });

  test("calls off says so", () => {
    expect(startCall(callsConfig({ provider: "off", customUrl: "" }), "dm", "slirc", "12345678")).toEqual({ notice: "Calls are turned off for this instance." });
  });

  test("is in the slash catalog and the help list", () => {
    expect(slashCommand("call")).toBeDefined();
    expect(HELP_TOPICS.some((topic) => topic.command === "/call")).toBe(true);
  });
});

describe("framing", () => {
  test("MiroTalk and LiveKit open in the panel; Jitsi, Google Meet and custom URLs open a new tab", () => {
    expect(Object.fromEntries(CALL_PROVIDERS.map((item) => [item.id, !!item.framable]))).toEqual({ mirotalk: true, "jitsi-ffmuc": false, livekit: true, "google-meet": false, custom: false, off: false });
    expect(FRAMABLE_CALL_ORIGINS).toEqual(["https://p2p.mirotalk.com", "https://meet.livekit.io"]);
    expect(callOpensInPanel(callUrl("https://p2p.mirotalk.com/join/{room}", "w-dm-1"))).toBe(true);
    expect(callOpensInPanel("https://meet.livekit.io/rooms/w-dm-1")).toBe(true);
    for (const url of ["https://meet.ffmuc.net/w-dm-1", "https://meet.google.com/new", "https://meet.example.com/w-dm-1", "http://p2p.mirotalk.com/join/x", "https://user@p2p.mirotalk.com/join/x", "https://p2p.mirotalk.com.evil.test/join/x", "not a url"]) expect(callOpensInPanel(url)).toBe(false);
  });

  test("the Mac app allows camera and mic for the same origins", async () => {
    const swift = await Bun.file(new URL("../../desktop/Slirc/AppDelegate.swift", import.meta.url)).text();
    const line = swift.split("\n").find((text) => text.includes("static let callOrigins"))!;
    expect([...line.matchAll(/"(https:[^"]+)"/g)].map((match) => match[1])).toEqual([...FRAMABLE_CALL_ORIGINS]);
  });

  test("a posted call line reads back as a card", () => {
    expect(parseCallMessage(callMessage("https://p2p.mirotalk.com/join/w-dm-1", "standup"))).toEqual({ topic: "standup", url: "https://p2p.mirotalk.com/join/w-dm-1" });
    expect(parseCallMessage(callMessage("https://meet.google.com/new"))).toEqual({ topic: "", url: "https://meet.google.com/new" });
    expect(parseCallMessage("Started a call: http://p2p.mirotalk.com/join/x")).toBeNull();
    expect(parseCallMessage("see https://p2p.mirotalk.com/join/x")).toBeNull();
  });
});

test("agent DMs never start a call", () => {
  const calls = callsConfig({ provider: "mirotalk", customUrl: "" });
  expect(startCall(calls, "agent", "chat", "abcd1234")).toEqual({ notice: "Agents can't take calls." });
});
