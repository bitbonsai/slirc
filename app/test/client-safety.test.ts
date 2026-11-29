import { afterEach, expect, test } from "bun:test";
import { createSafety } from "@client/safety.ts";

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });
const reactive = <T extends object>(value: T) => value;
const message = (over: Record<string, unknown> = {}) => ({ id: "m1", serverId: "s1", conversationId: "room:#r", authorNick: "Mara", authorAccount: "mara", text: "hi", ...over }) as any;

test("a blocked person's messages fold until shown, and only for them", () => {
  const safety = createSafety(reactive, { core: { account: "igor", directs: [] } as any });
  safety.apply({ blocked: ["mara"], contactEmail: "safety@example.test" });
  expect(safety.contactEmail).toBe("safety@example.test");
  expect(safety.hides(message())).toBe(true);
  expect(safety.hides(message({ id: "m2", authorNick: "zed", authorAccount: "zed" }))).toBe(false);
  safety.reveal(message());
  expect(safety.hides(message())).toBe(false);
  expect(safety.hides(message({ id: "m3" }))).toBe(true);
});

test("Report is offered on other people's sent messages only", () => {
  const safety = createSafety(reactive, { core: { account: "igor", directs: [] } as any });
  expect(safety.canReport(message())).toBe(true);
  expect(safety.canReport(message({ authorNick: "Igor", authorAccount: "igor" }))).toBe(false);
  expect(safety.canReport(message({ serverId: undefined }))).toBe(false);
});

test("blocking drops their DM from the list right away", async () => {
  const core = { account: "igor", directs: [{ nick: "mara", channel: "#dm-1" }, { nick: "zed", channel: "#dm-2" }] } as any;
  const calls: string[] = [];
  globalThis.fetch = (async (url: string, init: RequestInit) => { calls.push(`${init.method} ${url}`); return new Response(JSON.stringify({ blocked: ["mara"] })); }) as any;
  const safety = createSafety(reactive, { core });
  await safety.block("mara");
  expect(calls).toEqual(["PUT /api/blocks/mara"]);
  expect(safety.isBlocked("Mara")).toBe(true);
  expect(core.directs).toEqual([{ nick: "zed", channel: "#dm-2" }]);
});

test("a report sends the message and where it was, then thanks the reporter", async () => {
  let body: any = null;
  globalThis.fetch = (async (_url: string, init: RequestInit) => { body = JSON.parse(String(init.body)); return new Response("{}", { status: 201 }); }) as any;
  const safety = createSafety(reactive, { core: { account: "igor", directs: [] } as any, channelFor: () => "#r" });
  safety.openReport("mara", "Mara", message());
  safety.reason = "Rude";
  await safety.sendReport();
  expect(body).toEqual({ nick: "mara", reason: "Rude", channel: "#r", msgid: "s1", text: "hi" });
  expect(safety.reportSent).toBe(true);
  safety.openReport("igor");
  expect(safety.report?.nick).toBe("mara");
});
