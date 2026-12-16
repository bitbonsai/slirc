import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { cli, type Ran } from "../../src/harnesses/run.ts";
import type { Env } from "../../src/harnesses/types.ts";

export type Handler = (root: string, args: string[], env: Env, cwd: string) => Ran;

const fakes = new Map<string, { handler: Handler; root: string }>();
const real = cli.spawn;
cli.spawn = (bin, args, env, cwd, timeout) => {
  const path = bin.includes("/") ? bin : (env.PATH ?? "").split(delimiter).filter(Boolean).map((dir) => join(dir, bin)).find((item) => existsSync(item));
  const fake = path ? fakes.get(path) : undefined;
  return fake ? fake.handler(fake.root, args, env, cwd ?? process.cwd()) : real(bin, args, env, cwd, timeout);
};

function sharedScript(): string {
  const text = `#!/bin/sh\nexec "${process.execPath}" "${import.meta.path}" "$0" "$@"\n`;
  const path = join(tmpdir(), `slirc-fake-bin-${createHash("sha256").update(text).digest("hex").slice(0, 16)}.sh`);
  if (!existsSync(path)) {
    const next = `${path}.${process.pid}`;
    writeFileSync(next, text);
    chmodSync(next, 0o755);
    renameSync(next, path);
  }
  return path;
}

export function fakeBin(root: string, name: string, module: string, exported: string, handler: Handler): () => void {
  const bin = join(root, "bin");
  mkdirSync(bin, { recursive: true });
  const path = join(bin, name);
  writeFileSync(join(root, `fake-${name}.json`), JSON.stringify({ module, exported }));
  symlinkSync(sharedScript(), path);
  fakes.set(path, { handler, root });
  return () => { fakes.delete(path); };
}

export const ok = (stdout = ""): Ran => ({ status: 0, stdout, stderr: "" });
export const failed = (stderr: string): Ran => ({ status: 1, stdout: "", stderr: `${stderr}\n` });

if (import.meta.main) {

  const [self, ...args] = process.argv.slice(2);
  const root = dirname(dirname(self!));
  const { module, exported } = JSON.parse(readFileSync(join(root, `fake-${self!.split("/").at(-1)}.json`), "utf8"));
  const handler = (await import(module))[exported] as Handler;
  const result = handler(root, args, process.env, process.cwd());
  if (result.stdout) await Bun.write(Bun.stdout, result.stdout);
  if (result.stderr) await Bun.write(Bun.stderr, result.stderr);
  process.exit(result.status ?? 1);
}
