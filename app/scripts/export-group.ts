// Build a group export from the command line, without a browser session:
//
//   bun scripts/export-group.ts <slug> --out <path>
//
// The zip is the one Admin > Groups > Export downloads (src/group-export.ts). It is written to
// <path> readable by its owner only, and never over an existing file. Run it in the app container:
// it needs DB_PATH and the oper connection (ERGO_HOST, ERGO_PORT, ERGO_OPER_USER, ERGO_OPER_PASS),
// the same environment the app uses. On a self-hosted install, `slirc export-group <slug>` runs it.
// Exits 0 when the file is written, 2 for a wrong command line, 1 for anything else.

import { exportGroupToFile, parseExportArgs } from "../src/group-export-file.ts";

const args = parseExportArgs(process.argv.slice(2));
if (!args) {
  console.error("usage: export-group.ts <slug> --out <path>");
  process.exit(2);
}
try {
  const { instanceHost } = await import("../src/agent-connect.ts");
  const manifest = await exportGroupToFile(args, { host: instanceHost() }) as { channels?: { channel: string; messages: number }[]; threads?: { channel: string; messages: number }[]; uploads?: { count: number } };
  for (const channel of manifest.channels ?? []) console.log(`${channel.channel}  ${channel.messages} messages`);
  for (const thread of manifest.threads ?? []) console.log(`${thread.channel}  ${thread.messages} messages (thread)`);
  console.log(`uploads: ${manifest.uploads?.count ?? 0}`);
  console.log(`Written to ${args.out}`);
  process.exit(0);
} catch (error) {
  console.error(`export failed: ${error instanceof Error ? error.message : error}`);
  process.exit(1);
}
