import "./fixture.ts";
import { expect, test } from "bun:test";

// "Can read my DMs" failed on a DM the relay had never joined: its JOIN raced the DM's provisioning,
// was refused, and the relay never tried again. Ergo then refused the read with FAIL, and the reader
// only gave up after its 5 s timeout.
process.env.SLIRC_HELPERS_ENABLED = "false";
const { pageHistoryResult } = await import("../src/history.ts");
const { forgetRefusedJoin } = await import("../src/slirc-bot.ts");

function failingClient(fail: string[]) {
  const waiters: ((m: any) => boolean)[] = [];
  return {
    waitFor(pred: (m: any) => boolean) { waiters.push(pred); return new Promise<void>(() => {}); },
    send() { queueMicrotask(() => { for (const w of waiters.splice(0)) if (!w({ command: "FAIL", params: fail, tags: {} })) waiters.push(w); }); return true; },
  } as any;
}

test("a FAIL for the channel ends the page at once, marked incomplete", async () => {
  const started = performance.now();
  const page = await pageHistoryResult(failingClient(["CHATHISTORY", "INVALID_TARGET", "BEFORE", "#dm-ada-wolff", "Messages could not be retrieved"]), "#dm-ada-wolff", "*", 50, 5_000, true);
  expect(page).toEqual({ items: [], complete: false });
  expect(performance.now() - started).toBeLessThan(1_000);
});

test("a FAIL about another channel leaves the page waiting", async () => {
  const page = await pageHistoryResult(failingClient(["CHATHISTORY", "INVALID_TARGET", "BEFORE", "#other", "Messages could not be retrieved"]), "#dm-ada-wolff", "*", 50, 50);
  expect(page.complete).toBe(false);
});

test("the relay forgets a refused JOIN so its next sync joins again", () => {
  const channels = new Set(["#dm-ada-wolff", "#general"]);
  expect(forgetRefusedJoin({ command: "403", params: ["slirc", "#dm-ada-wolff", "Only server operators can create new channels"], tags: {} } as any, channels)).toBe(true);
  expect(forgetRefusedJoin({ command: "473", params: ["slirc", "#General", "Cannot join channel (+i)"], tags: {} } as any, channels)).toBe(true);
  expect(channels.size).toBe(0);
  expect(forgetRefusedJoin({ command: "PRIVMSG", params: ["#x", "hi"], tags: {} } as any, new Set(["#x"]))).toBe(false);
});
