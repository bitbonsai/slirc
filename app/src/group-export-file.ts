import { createReadStream, existsSync } from "node:fs";
import { open, rm } from "node:fs/promises";
import { pipeline } from "node:stream/promises";
import { buildGroupExport, type GroupExport } from "./group-export.ts";

export type ExportArgs = { slug: string; out: string };

export function parseExportArgs(args: string[]): ExportArgs | null {
  let slug = "", out = "";
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!;
    if (arg === "--out") {
      const value = args[++index];
      if (!value || out) return null;
      out = value;
    } else if (arg.startsWith("-") || slug) return null;
    else slug = arg;
  }
  return slug && out ? { slug, out } : null;
}

export async function exportGroupToFile(args: ExportArgs, options: { host: string; build?: typeof buildGroupExport }): Promise<GroupExport["manifest"]> {

  if (existsSync(args.out)) throw new Error(`${args.out} already exists. Choose another path or remove it first.`);
  const built = await (options.build ?? buildGroupExport)(args.slug, { host: options.host });
  try {

    const handle = await open(args.out, "wx", 0o600).catch((error) => {
      throw new Error(error?.code === "EEXIST" ? `${args.out} already exists. Choose another path or remove it first.` : `Could not write ${args.out}: ${error?.code ?? error}`);
    });
    try {
      await pipeline(createReadStream(built.path), handle.createWriteStream());
    } catch (error) {
      await handle.close().catch(() => {});
      await rm(args.out, { force: true });
      throw error;
    }
    return built.manifest;
  } finally {
    await built.cleanup();
  }
}
