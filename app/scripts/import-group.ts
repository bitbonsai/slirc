const args = process.argv.slice(2);
const flag = (name: string) => args.includes(name);
const value = (name: string) => { const at = args.indexOf(name); return at >= 0 ? args[at + 1] : undefined; };
const [step, zip] = args.filter((arg, index) => !arg.startsWith("--") && !["--owner", "--history-db"].includes(args[index - 1] ?? ""));
const keepNames = flag("--keep-names");

function usage(): never {
  console.error("usage: import-group.ts channels <zip> [--owner <nick>] [--keep-names]\n       import-group.ts history <zip> --history-db <ergo_history.db> --ergo-stopped [--keep-names]");
  process.exit(2);
}

try {
  if (!zip) usage();
  if (step === "channels") {
    const owner = value("--owner") || process.env.OWNER_NICK || process.env.ADMIN_NICK || "";
    if (!owner) throw new Error("Pass --owner with the nick that should own the imported channels.");
    const { importGroupChannels } = await import("../src/group-import.ts");
    const report = await importGroupChannels(zip, { owner, keepNames });
    for (const channel of report.channels) console.log(`${channel.channel}  ${channel.created ? "created" : "already here"}${channel.from === channel.channel ? "" : `  (was ${channel.from})`}`);
    for (const thread of report.threads) console.log(`${thread.channel}  thread of ${thread.parent}, ${thread.created ? "created" : "already here"}`);
    console.log(`uploads: ${report.uploads.added} added, ${report.uploads.present} already here`);
    console.log(`reply threads: ${report.replyThreads.roots} added, with ${report.replyThreads.messages} replies`);
    if (report.group) console.log(`group: ${report.group}`);
    console.log("Next: stop Ergo and run the history step.");
  } else if (step === "history") {
    const historyDb = value("--history-db");
    if (!historyDb) usage();
    const { importHistory } = await import("../src/group-import-history.ts");
    const reports = await importHistory(zip, historyDb, { keepNames, ergoStopped: flag("--ergo-stopped") });
    for (const report of reports) {
      console.log(`${report.channel}  ${report.written} written, ${report.present} already here${report.invalid ? `, ${report.invalid} skipped as not valid` : ""}`);
    }
    console.log("Done. Start Ergo again.");
  } else usage();
  process.exit(0);
} catch (error) {
  console.error(`import failed: ${error instanceof Error ? error.message : error}`);
  process.exit(1);
}
