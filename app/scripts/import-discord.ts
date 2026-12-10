// Bring one Discord channel's history from a DiscordChatExporter JSON file into Slirc.
//
//   bun scripts/import-discord.ts doctor <export.json> [--channel '#general']
//       Reads the file and says what would happen. Changes nothing.
//
//   bun scripts/import-discord.ts apply <export.json> --history-db <ergo_history.db> --ergo-stopped [--channel '#general']
//   bun scripts/import-discord.ts apply --staged [dir] --history-db <ergo_history.db> --ergo-stopped
//       With Ergo STOPPED, writes the messages into Ergo's history database with their original
//       times, ids and replies. The staged form is what Admin > Discord import saved, and is the
//       same thing; either writes only what is not there yet.
//
// The destination channel must already exist. Create it in the app, import, then start Ergo again.

import { readFileSync } from "node:fs";
import { applyDiscord, parseDiscordExport, readStaged, stagedDir, type StagedImport } from "../src/discord-import.ts";

const args = process.argv.slice(2);
const flag = (name: string) => args.includes(name);
const value = (name: string) => { const at = args.indexOf(name); return at >= 0 ? args[at + 1] : undefined; };
const [step, file] = args.filter((arg, index) => !arg.startsWith("--") && !["--channel", "--history-db"].includes(args[index - 1] ?? ""));

const usage = (): never => {
  console.error("usage: import-discord.ts doctor <export.json> [--channel '#general']\n       import-discord.ts apply <export.json> --history-db <ergo_history.db> --ergo-stopped [--channel '#general']\n       import-discord.ts apply --staged [dir] --history-db <ergo_history.db> --ergo-stopped");
  process.exit(2);
};

function readExport(path: string) {
  const parsed = parseDiscordExport(readFileSync(path, "utf8"), { channel: value("--channel") });
  for (const warning of parsed.doctor.warnings) console.error(`note: ${warning}`);
  if (!parsed.doctor.ok) throw new Error(parsed.doctor.errors.join(" "));
  return parsed;
}

try {
  if (step === "doctor") {
    if (!file) usage();
    const { doctor, channel } = readExport(file);
    console.log(`${doctor.source || "this channel"} → ${channel}`);
    console.log(`${doctor.messages} messages from ${doctor.authors} people, ${doctor.firstAt} to ${doctor.lastAt}`);
    console.log(`${doctor.replies} replies, ${doctor.unmatchedReplies} replies to messages not in the export, ${doctor.attachments} attachments (linked, not downloaded)`);
    console.log(doctor.skipped ? `${doctor.skipped} messages would be left out, so ${doctor.messages} would be imported` : "Everything in the export can be imported.");
    console.log(`Next: stop Ergo, then run this with apply and --history-db.`);
  } else if (step === "apply") {
    const historyDb = value("--history-db");
    if (!historyDb) usage();
    const sources: StagedImport[] = flag("--staged") ? readStaged(file || stagedDir()) : file ? [readExport(file)] : [];
    if (!sources.length) usage();
    for (const report of applyDiscord({ historyDb, ergoStopped: flag("--ergo-stopped"), sources })) {
      console.log(`${report.channel}  ${report.written} written, ${report.present} already here`);
    }
    console.log("Done. Start Ergo again.");
  } else usage();
  process.exit(0);
} catch (error) {
  console.error(`discord import failed: ${error instanceof Error ? error.message : error}`);
  process.exit(1);
}
