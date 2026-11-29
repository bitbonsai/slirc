import { spawnSync } from "node:child_process";
import { statSync } from "node:fs";
import { delimiter, join } from "node:path";
import type { Env, Harness } from "./types.ts";

// Every call a harness module makes to its agent's CLI goes through here. `claude` and `codex`
// take a moment to start, so inside one detect, status, install or uninstall each read is asked
// once (withReads). Commands that change something always run. Tests swap `cli.spawn` to answer
// in-process.

export type Ran = { status: number | null; stdout: string; stderr: string; error?: Error };
type Options = { cwd?: string; timeout?: number; detail?: (lines: string[]) => string | undefined };

export const cli = {
  spawn(bin: string, args: string[], env: Env, cwd: string | undefined, timeout: number): Ran {
    const result = spawnSync(bin, args, { env, cwd, encoding: "utf8", timeout, stdio: ["ignore", "pipe", "pipe"] });
    return { status: result.status, stdout: result.stdout ?? "", stderr: result.stderr ?? "", error: result.error };
  },
};

export function onPath(env: Env, bin: string): boolean {
  return (env.PATH ?? "").split(delimiter).some((dir) => {
    try { return dir !== "" && statSync(join(dir, bin)).isFile(); } catch { return false; }
  });
}

export function run(bin: string, env: Env, args: string[], options: Options = {}): string {
  const result = cli.spawn(bin, args, env, options.cwd, options.timeout ?? 120_000);
  if (result.status === 0) return result.stdout;
  const lines = `${result.stderr}\n${result.stdout}`.split("\n").map((line) => line.trim()).filter(Boolean);
  const detail = (options.detail ? options.detail(lines) : lines.at(-1)) ?? result.error?.message;
  throw new Error(`${bin} ${args.join(" ")} failed${detail ? `: ${detail}` : ""}`);
}

let reads: Map<string, string | undefined> | undefined;

// A read: the output, or undefined when the command fails. Asked once per withReads scope.
export function probe(bin: string, env: Env, args: string[], options: Options = {}): string | undefined {
  const key = JSON.stringify([bin, options.cwd ?? "", args]);
  if (reads?.has(key)) return reads.get(key);
  let output: string | undefined;
  try { output = run(bin, env, args, options); } catch { output = undefined; }
  reads?.set(key, output);
  return output;
}

// Runs fn with one answer per read. Nested calls share the outer scope; steps applied later read afresh.
export function once<T>(fn: () => T): T {
  if (reads) return fn();
  reads = new Map();
  try { return fn(); } finally { reads = undefined; }
}

export function withReads(harness: Harness): Harness {
  return {
    ...harness,
    detect: (env) => once(() => harness.detect(env)),
    status: (env, version) => once(() => harness.status(env, version)),
    install: (env, version) => once(() => harness.install(env, version)),
    uninstall: (env) => once(() => harness.uninstall(env)),
  };
}
