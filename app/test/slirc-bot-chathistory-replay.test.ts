import "./fixture.ts";
import { expect, test } from "bun:test";
import { parseLine } from "../shared/irc.ts";
import { isChathistoryReplay } from "../src/slirc-bot.ts";

test("isChathistoryReplay drops nested draft/multiline lines inside chathistory and lets live multiline through", () => {
  const batches = new Set<string>();

  // CHATHISTORY replay with a nested draft/multiline batch (such as an old updates note).
  expect(isChathistoryReplay(parseLine(":ergo.test BATCH +ch1 chathistory #open-chat"), batches)).toBe(true);
  expect(isChathistoryReplay(parseLine("@batch=ch1;msgid=m1;time=2026-12-01T10:00:00Z :updates!u@h BATCH +ml1 draft/multiline #open-chat"), batches)).toBe(true);
  expect(isChathistoryReplay(parseLine("@batch=ml1 :updates!u@h PRIVMSG #open-chat :- First bullet"), batches)).toBe(true);
  expect(isChathistoryReplay(parseLine("@batch=ml1 :updates!u@h PRIVMSG #open-chat :- Second bullet"), batches)).toBe(true);
  expect(isChathistoryReplay(parseLine("@batch=ch1 :updates!u@h BATCH -ml1"), batches)).toBe(true);
  expect(isChathistoryReplay(parseLine(":ergo.test BATCH -ch1"), batches)).toBe(true);
  expect(batches.size).toBe(0);

  // A live multiline message outside chathistory is not dropped.
  expect(isChathistoryReplay(parseLine("@msgid=m2 :updates!u@h BATCH +ml2 draft/multiline #open-chat"), batches)).toBe(false);
  expect(isChathistoryReplay(parseLine("@batch=ml2 :updates!u@h PRIVMSG #open-chat :- Live bullet"), batches)).toBe(false);
  expect(isChathistoryReplay(parseLine(":updates!u@h BATCH -ml2"), batches)).toBe(false);
});
