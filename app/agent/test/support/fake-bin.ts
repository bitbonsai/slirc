import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { cli, type Ran } from "../../src/harnesses/run.ts";
import type { Env } from "../../src/harnesses/types.ts";

// A stand-in agent CLI for tests, answered two ways by one handler. Harness modules in the test's
// own process reach it through run.ts's cli.spawn, with no new process. Anything that runs it for
// real (the built CLI in cli.test.ts, a shell in pi-paste.test.ts) finds a small script on PATH
// that runs the same handler.
export type Handler = (root: string, args: string[], env: Env, cwd: string) => Ran;

const fakes = new Map<string, { handler: Handler; root: string }>();
const real = cli.spawn;
cli.spawn = (bin, args, env, cwd, timeout) => {
  const path = bin.includes("/") ? bin : (env.PATH ?? "").split(delimiter).filter(Boolean).map((dir) => join(dir, bin)).find((item) => existsSync(item));
  const fake = path ? fakes.get(path) : undefined;
  return fake ? fake.handler(fake.root, args, env, cwd ?? process.cwd()) : real(bin, args, env, cwd, timeout);
};

// macOS checks every new executable the first time it runs, which costs about 200 ms. Each fake is
// a symlink to one shared script, kept in the temp folder under a hash of its text, so that check
// happens once per checkout instead of once per test.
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

// Puts <root>/bin/<name> on PATH. `module` is the file that exports `exported`, the handler.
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
  // $0 is the fake's own path, <root>/bin/<name>.
  const [self, ...args] = process.argv.slice(2);
  const root = dirname(dirname(self!));
  const { module, exported } = JSON.parse(readFileSync(join(root, `fake-${self!.split("/").at(-1)}.json`), "utf8"));
  const handler = (await import(module))[exported] as Handler;
  const result = handler(root, args, process.env, process.cwd());
  if (result.stdout) await Bun.write(Bun.stdout, result.stdout);
  if (result.stderr) await Bun.write(Bun.stderr, result.stderr);
  process.exit(result.status ?? 1);
}
