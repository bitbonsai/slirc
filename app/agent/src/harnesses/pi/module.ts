import { existsSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { harnessInfo } from "../../../../shared/harnesses.ts";
import type { Env, Harness } from "../types.ts";
import { onPath, probe as ask, run as runCli, withReads } from "../run.ts";

const NPM_SOURCE = "npm:slirc-agent";
const source = (env: Env) => env.SLIRC_PI_SOURCE || NPM_SOURCE;
const agentDir = (env: Env) => env.PI_CODING_AGENT_DIR || join(env.HOME || homedir(), ".pi", "agent");

const piOptions = { timeout: 300_000, detail: (lines: string[]) => { const kept = lines.filter((line) => !line.startsWith("Warning:")); return kept.find((line) => /error/i.test(line)) ?? kept.at(-1); } };
const run = (env: Env, args: string[]) => runCli("pi", env, args, piOptions);
const probe = (env: Env, args: string[]) => ask("pi", env, args, piOptions);

export const npmRetry = { tries: 6, waitMs: 5_000 };
const pause = (ms: number) => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); };

function install(env: Env, target: string, version: string): void {
  for (let attempt = 1; ; attempt++) {
    try { run(env, ["install", target]); return; }
    catch (error) {
      if (!/ETARGET|notarget/i.test(error instanceof Error ? error.message : String(error))) throw error;
      if (attempt >= npmRetry.tries) throw new Error(`npm doesn't offer slirc-agent ${version} yet. That's a short delay npm has after each release. Wait a minute, then run this again.`);
      pause(npmRetry.waitMs);
    }
  }
}

export function installedFolder(env: Env, listing = probe(env, ["list"]) ?? ""): string | undefined {
  const lines = listing.split("\n").map((line) => line.trim());
  const wanted = source(env);
  const local = existsSync(wanted) ? realpathSync(wanted) : undefined;
  for (let index = 0; index < lines.length - 1; index++) {
    const folder = lines[index + 1];
    const named = lines[index] === wanted || lines[index].startsWith(`${wanted}@`);
    const same = local !== undefined && existsSync(folder) && realpathSync(folder) === local;
    if (named || same) return folder;
  }
  return undefined;
}

function packageVersion(folder: string): string | undefined {
  try { return JSON.parse(readFileSync(join(folder, "package.json"), "utf8")).version; } catch { return undefined; }
}

function conflict(env: Env): string | undefined {
  const dir = join(agentDir(env), "extensions");
  const found = ["slirc.ts", "slirc.js", "slirc"].map((name) => join(dir, name)).find((path) => existsSync(path));
  return found ? `${found} is another Slirc extension. Move it out of ${dir}, then run this again.` : undefined;
}

const pi: Harness = {
  ...harnessInfo.pi,

  sessionKey: (env) => env.PI_CODING_AGENT === "true" && env.PI_SESSION_ID ? env.PI_SESSION_ID : undefined,

  detect(env) {
    const installed = onPath(env, "pi");
    const version = installed ? probe(env, ["--version"])?.trim().split("\n").at(-1) : undefined;
    return { installed, inside: env.PI_CODING_AGENT === "true", ...(version ? { version } : {}) };
  },

  status(env, version) {
    const blocked = conflict(env);
    if (blocked) return { state: "conflict", detail: blocked };
    const folder = installedFolder(env);
    if (!folder) return { state: "missing" };
    const installed = packageVersion(folder);

    if (env.SLIRC_PI_SOURCE) return { state: "current", ...(installed ? { version: installed } : {}) };
    if (!installed || installed !== version) return { state: "outdated", ...(installed ? { version: installed } : {}) };
    return { state: "current", version: installed };
  },

  install(env, version) {
    const status = pi.status(env, version);
    if (status.state === "current" || status.state === "conflict") return [];

    const target = env.SLIRC_PI_SOURCE ? resolve(env.SLIRC_PI_SOURCE) : `${NPM_SOURCE}@${version}`;
    return [{ doing: `pi install ${target}`, apply: () => install(env, target, version) }];
  },

  uninstall(env) {
    const listed = (probe(env, ["list"]) ?? "").split("\n").map((line) => line.trim()).find((line) => line === source(env) || line.startsWith(`${NPM_SOURCE}@`));
    return listed ? [{ doing: `pi remove ${listed}`, apply: () => { run(env, ["remove", listed]); } }] : [];
  },

  launch(host, env, extra) {
    return { bin: "pi", args: extra, env: { ...env, SLIRC_CONNECT: host } };
  },
};

export default withReads(pi);
