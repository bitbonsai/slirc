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
