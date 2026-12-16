import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { harnessInfo } from "../../../../shared/harnesses.ts";
import type { Env, Harness } from "../types.ts";
import { onPath, probe, run, withReads } from "../run.ts";
import { unsupported } from "./shared.ts";

const PACKAGE = "slirc-agent-opencode";

function bundled(env: Env): string {
  if (env.SLIRC_OPENCODE_SOURCE) return env.SLIRC_OPENCODE_SOURCE;
  const here = dirname(fileURLToPath(import.meta.url));
  return [join(here, "opencode"), join(here, "..", "..", "..", "dist", "opencode")].find((path) => existsSync(path)) ?? join(here, "opencode");
}

const configHome = (env: Env) => env.XDG_CONFIG_HOME || join(env.HOME || homedir(), ".config");
export const pluginFolder = (env: Env) => join(configHome(env), "opencode", "plugins", "slirc");

const manifest = (folder: string): { name?: string; version?: string } | undefined => {
  try { return JSON.parse(readFileSync(join(folder, "package.json"), "utf8")); } catch { return undefined; }
};

function version(env: Env): string | undefined {
  if (!onPath(env, "opencode")) return undefined;
  return probe("opencode", env, ["--version"], { timeout: 30_000 })?.trim().match(/v?(\d+\.\d+\.\d+\S*)/)?.[1];
}

function legacy(folder: string): boolean {
  if (existsSync(join(folder, "package.json"))) return false;
  try { return readFileSync(join(folder, "index.js"), "utf8").includes("slirc-agent.opencode.v2"); } catch { return false; }
}

function conflict(env: Env): string | undefined {
  const refused = unsupported(version(env));
  if (refused) return refused;
  const folder = pluginFolder(env);
  if (existsSync(folder) && manifest(folder)?.name !== PACKAGE && !legacy(folder)) return `${folder} is another plugin named slirc. Move it out of ${dirname(folder)}, then run this again.`;
  return undefined;
}

const opencode: Harness = {
  ...harnessInfo.opencode,

  sessionKey: (env) => env.OPENCODE === "1" && env.OPENCODE_SESSION_ID ? env.OPENCODE_SESSION_ID : undefined,

  detect(env) {
    const found = version(env);
    return { installed: onPath(env, "opencode"), inside: env.OPENCODE === "1", ...(found ? { version: found } : {}) };
  },

  status(env, wanted) {
    const blocked = conflict(env);
    if (blocked) return { state: "conflict", detail: blocked };
    if (legacy(pluginFolder(env))) return { state: "outdated", version: "2.x" };
    const installed = manifest(pluginFolder(env))?.version;
    if (!installed) return { state: "missing" };
    return { state: installed === wanted ? "current" : "outdated", version: installed };
  },

  install(env, wanted) {
    const status = opencode.status(env, wanted);
    if (status.state === "current" || status.state === "conflict") return [];
    const folder = pluginFolder(env);
    return [{
      doing: `copy the Slirc plugin to ${folder}`,
      apply: () => {
        const source = bundled(env);
        const found = manifest(source)?.version;
        if (manifest(source)?.name !== PACKAGE) throw new Error(`The Slirc plugin for OpenCode is missing from ${source}. Reinstall slirc-agent, then run this again.`);
        if (found !== wanted && !env.SLIRC_OPENCODE_SOURCE) throw new Error(`The bundled OpenCode plugin is ${found}, not ${wanted}. Reinstall slirc-agent, then run this again.`);

        mkdirSync(dirname(folder), { recursive: true });
        const next = `${folder}.new`;
        rmSync(next, { recursive: true, force: true });
        cpSync(source, next, { recursive: true });
        rmSync(folder, { recursive: true, force: true });
        renameSync(next, folder);
      },
    }, {

      doing: "reload OpenCode so it loads the plugin",
      apply: () => {
        try { run("opencode", env, ["reload"], { timeout: 60_000 }); }
        catch { throw new Error("opencode reload failed. Quit OpenCode and start it again, then type /slirc in a session."); }
      },
    }];
  },

  uninstall(env) {
    const folder = pluginFolder(env);
    return manifest(folder)?.name === PACKAGE || legacy(folder) ? [{ doing: `delete ${folder}`, apply: () => rmSync(folder, { recursive: true, force: true }) }] : [];
  },

  launch(host, env, extra) {
    return { bin: "opencode", args: extra, env: { ...env, SLIRC_CONNECT: host } };
  },
};

export default withReads(opencode);
