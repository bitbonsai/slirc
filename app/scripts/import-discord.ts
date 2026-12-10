// Bring one Discord channel's history from a DiscordChatExporter JSON file into Slirc, or drain
// whatever is waiting in the queue.
//
//   bun scripts/import-discord.ts doctor <export.json> [--channel '#general']
//       Reads the file and says what would happen. Changes nothing.
//
//   bun scripts/import-discord.ts stage <export.json> [--channel '#general']
//       Checks the file and puts it in the queue. With the instance running.
//
//   bun scripts/import-discord.ts drain --history-db <ergo_history.db> --ergo-stopped
//       With Ergo STOPPED, one staged file at a time: writes its messages into Ergo's history
//       database with their original times, ids and replies, then moves the file to done/ (or to
//       failed/ when it cannot be read). A file staged meanwhile is picked up in the same run.
//
//   bun scripts/import-discord.ts apply <export.json> --history-db <db> --ergo-stopped [--channel '#general']
//       The same write for one file, without the queue.
//
// The destination channel must already exist. Create it in the app, import, then start Ergo again.

import { readFileSync } from "node:fs";
import { applyDiscord, drainStaged, parseDiscordExport, stageDiscord, doneDir, failedDir, stagedDir, type StagedImport } from "../src/discord-import.ts";

const args = process.argv.slice(2);
const flag = (name: string) => args.includes(name);
const takesValue = new Set(["--channel", "--history-db", "--staged", "--done", "--failed"]);
const value = (name: string) => { const at = args.indexOf(name); return at >= 0 ? args[at + 1] : undefined; };
const [step, file] = args.filter((arg, index) => !arg.startsWith("--") && !takesValue.has(args[index - 1] ?? ""));

const usage = (): never => {
  console.error("usage: import-discord.ts doctor <export.json> [--channel '#general']\n       import-discord.ts stage <export.json> [--channel '#general']\n       import-discord.ts drain --history-db <ergo_history.db> --ergo-stopped [--staged dir] [--done dir] [--failed dir]\n       import-discord.ts apply <export.json> --history-db <ergo_history.db> --ergo-stopped [--channel '#general']");
  process.exit(2);
};

function readExport(path: string) {
  const parsed = parseDiscordExport(readFileSync(path, "utf8"), { channel: value("--channel") });
  for (const warning of parsed.doctor.warnings) console.error(`note: ${warning}`);
  if (!parsed.doctor.ok) throw new Error(parsed.doctor.errors.join(" "));
  return parsed;
}

function summary(doctor: ReturnType<typeof readExport>["doctor"], channel: string): void {
  console.log(`${doctor.source || "this channel"} → ${channel}`);
  console.log(`${doctor.messages} messages from ${doctor.authors} people, ${doctor.firstAt} to ${doctor.lastAt}`);
  console.log(`${doctor.replies} replies, ${doctor.unmatchedReplies} replies to messages not in the export, ${doctor.attachments} attachments (linked, not downloaded)`);
  if (doctor.skipped) console.log(`${doctor.skipped} messages will be left out.`);
}

try {
  if (step === "doctor") {
    if (!file) usage();
    const { doctor, channel } = readExport(file);
    summary(doctor, channel);
    console.log("Everything in the export can be imported. Next: stage it, then drain with Ergo stopped.");
  } else if (step === "stage") {
    if (!file) usage();
    const { doctor, channel, messages } = readExport(file);
    summary(doctor, channel);
    const staged = await stageDiscord(channel, messages);
    console.log(`${staged} is ready. Stop Ergo, then drain with --history-db.`);
  } else if (step === "drain") {
    const historyDb = value("--history-db");
    if (!historyDb) usage();
    const report = drainStaged({ historyDb, ergoStopped: flag("--ergo-stopped"), dir: value("--staged"), done: value("--done"), failed: value("--failed") });
    for (const applied of report.applied) console.log(`${applied.channel}  ${applied.written} written, ${applied.present} already here`);
    for (const broken of report.failed) console.error(`${broken.file}  left out: ${broken.error}`);
    if (report.remaining) console.error(`${report.remaining} file(s) still in ${value("--staged") || stagedDir()}; run this again.`);
    console.log(`${report.applied.length} imported (moved to ${value("--done") || doneDir()}), ${report.failed.length} failed${report.failed.length ? ` (kept in ${value("--failed") || failedDir()})` : ""}.`);
    console.log("Done. Start Ergo again.");
    if (report.failed.length) process.exitCode = 1;
  } else if (step === "apply") {
    const historyDb = value("--history-db");
    if (!historyDb) usage();
    if (!file) usage();
    const { channel, messages } = readExport(file);
    const sources: StagedImport[] = [{ file, channel, messages }];
    for (const report of applyDiscord({ historyDb, ergoStopped: flag("--ergo-stopped"), sources })) {
      console.log(`${report.channel}  ${report.written} written, ${report.present} already here`);
    }
    console.log("Done. Start Ergo again.");
  } else usage();
  process.exit(process.exitCode ?? 0);
} catch (error) {
  console.error(`discord import failed: ${error instanceof Error ? error.message : error}`);
  process.exit(1);
}
