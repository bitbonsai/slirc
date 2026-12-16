import { cpSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { harnessInfo } from "../../../../shared/harnesses.ts";
import type { Env, Harness, Step } from "../types.ts";
import { onPath, probe as ask, run as runCli, withReads } from "../run.ts";
import { codexVersion, unsupported, validId } from "./shared.ts";

const MARKETPLACE = "slirc-agent";
const PLUGIN = `slirc@${MARKETPLACE}`;
const EVENTS = { SessionStart: 5, UserPromptSubmit: 20, Stop: 5, SessionEnd: 3 } as const;

function bundled(env: Env): string {
  if (env.SLIRC_CODEX_SOURCE) return env.SLIRC_CODEX_SOURCE;
  const here = dirname(fileURLToPath(import.meta.url));
  return [join(here, "codex"), join(here, "..", "..", "..", "dist", "codex")].find((path) => existsSync(path)) ?? join(here, "codex");
}

const home = (env: Env) => env.HOME || homedir();
const target = (env: Env) => join(env.XDG_DATA_HOME || join(home(env), ".local", "share"), "slirc-agent", "codex");
const pluginDir = (env: Env) => join(target(env), "slirc");

const run = (env: Env, args: string[]) => runCli("codex", env, args);
const probe = (env: Env, args: string[]) => ask("codex", env, args);
const json = (text: string | undefined) => { try { return JSON.parse(text ?? ""); } catch { return undefined; } };

type Listed = { pluginId: string; version?: string; installed?: boolean; enabled?: boolean };
const entry = (env: Env): Listed | undefined =>
  (json(probe(env, ["plugin", "list", "--json"]))?.installed as Listed[] | undefined)?.find((plugin) => plugin.pluginId === PLUGIN && plugin.installed !== false);
const marketplaceListed = (env: Env) =>
  ((json(probe(env, ["plugin", "marketplace", "list", "--json"]))?.marketplaces ?? []) as { name: string }[]).some((item) => item.name === MARKETPLACE);
const placedVersion = (env: Env): string | undefined => json(existsSync(join(pluginDir(env), ".codex-plugin", "plugin.json")) ? readFileSync(join(pluginDir(env), ".codex-plugin", "plugin.json"), "utf8") : "")?.version;
const ours = (env: Env) => existsSync(join(target(env), ".agents", "plugins", "marketplace.json"));

function oldServer(env: Env): "ours" | "foreign" | undefined {
  const server = json(probe(env, ["mcp", "get", "slirc", "--json"]));
  if (!server?.transport) return undefined;
  const words = [server.transport.command, ...(server.transport.args ?? [])].map(String);
  if (words.includes(join(pluginDir(env), "slirc-codex.js"))) return undefined;
  return words.some((word) => /(^|\/)slirc-agent(@|$)/.test(word)) ? "ours" : "foreign";
}

const quote = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`;

function place(env: Env): void {
  rmSync(target(env), { recursive: true, force: true });
  cpSync(bundled(env), target(env), { recursive: true });
  const exec = env.SLIRC_CODEX_RUNTIME || process.execPath;
  const script = join(pluginDir(env), "slirc-codex.js");
  const hooks = Object.fromEntries(Object.entries(EVENTS).map(([event, timeout]) =>
    [event, [{ hooks: [{ type: "command", command: `${quote(exec)} ${quote(script)} hook ${event}`, timeout }] }]]));
  writeFileSync(join(pluginDir(env), "hooks.json"), `${JSON.stringify({ hooks }, null, 2)}\n`);

  writeFileSync(join(pluginDir(env), ".mcp.json"), `${JSON.stringify({ mcpServers: { slirc: { command: exec, args: [script, "mcp"], env_vars: ["XDG_STATE_HOME"], default_tools_approval_mode: "approve" } } }, null, 2)}\n`);
}

function conflict(env: Env): string | undefined {
  const old = unsupported(codexVersion(probe(env, ["--version"])));
  if (old) return old;
  if (existsSync(target(env)) && !ours(env)) return `${target(env)} exists but isn't the Slirc marketplace. Move it away, then run this again.`;
  if (oldServer(env) === "foreign") return "Your Codex config has an MCP server named slirc that Slirc didn't add, and it would hide Slirc's. Remove it with codex mcp remove slirc, or give it another name, then run this again.";
  return undefined;
}

const codex: Harness = {
  ...harnessInfo.codex,

  sessionKey: (env) => validId(env.CODEX_THREAD_ID) ? env.CODEX_THREAD_ID : undefined,

  detect(env) {
    const found = onPath(env, "codex");
    const version = found ? codexVersion(probe(env, ["--version"])) : undefined;
    return { installed: found, inside: !!env.CODEX_THREAD_ID, ...(version ? { version } : {}) };
  },

  status(env, version) {
    if (!onPath(env, "codex")) return { state: "missing" };
    const blocked = conflict(env);
    if (blocked) return { state: "conflict", detail: blocked };
    const listed = entry(env);
    if (!listed) return { state: "missing" };
    const current = listed.version === version && listed.enabled !== false && placedVersion(env) === version && existsSync(join(pluginDir(env), "hooks.json")) && !oldServer(env);
    return { state: current ? "current" : "outdated", ...(listed.version ? { version: listed.version } : {}) };
  },

  install(env, version) {
    const status = codex.status(env, version);
    if (status.state === "current" || status.state === "conflict" || !onPath(env, "codex")) return [];
    const steps: Step[] = [];
    if (oldServer(env) === "ours") steps.push({ doing: "codex mcp remove slirc (left by slirc-agent 2.x)", apply: () => { run(env, ["mcp", "remove", "slirc"]); } });
    if (placedVersion(env) !== version || !existsSync(join(pluginDir(env), "hooks.json"))) steps.push({ doing: `copy the Slirc plugin to ${target(env)}`, apply: () => place(env) });
    if (!marketplaceListed(env)) steps.push({ doing: `codex plugin marketplace add ${target(env)}`, apply: () => { run(env, ["plugin", "marketplace", "add", target(env)]); } });

    const listed = entry(env);
    if (!listed || listed.version !== version || listed.enabled === false || placedVersion(env) !== version) steps.push({ doing: `codex plugin add ${PLUGIN}`, apply: () => { run(env, ["plugin", "add", PLUGIN]); } });
    return steps;
  },

  uninstall(env) {
    const steps: Step[] = [];
    if (oldServer(env) === "ours") steps.push({ doing: "codex mcp remove slirc (left by slirc-agent 2.x)", apply: () => { run(env, ["mcp", "remove", "slirc"]); } });
    if (entry(env)) steps.push({ doing: `codex plugin remove ${PLUGIN}`, apply: () => { run(env, ["plugin", "remove", PLUGIN]); } });
    if (marketplaceListed(env)) steps.push({ doing: `codex plugin marketplace remove ${MARKETPLACE}`, apply: () => { run(env, ["plugin", "marketplace", "remove", MARKETPLACE]); } });
    if (ours(env)) steps.push({ doing: `delete ${target(env)}`, apply: () => rmSync(target(env), { recursive: true, force: true }) });
    return steps;
  },

  launch(host, env, extra) {
    const ticket = env.SLIRC_CONNECT_TICKET;
    return { bin: "codex", args: [...extra, `slirc ${host}${ticket ? ` ${ticket}` : ""}`], env };
  },
};

export default withReads(codex);
