import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Ran } from "../../src/harnesses/run.ts";
import type { Env } from "../../src/harnesses/types.ts";
import { failed, fakeBin, ok } from "./fake-bin.ts";

// A stand-in `claude` on PATH for harness module tests. It answers the plugin commands the Claude
// Code module runs, keeps marketplaces and plugins in a file, reads the version from the added
// marketplace folder, and logs every call. Nothing here touches the real Claude Code.
export type FakeClaude = {
  root: string; env: Record<string, string>; calls(): string[];
  plugins(): { id: string; version: string; enabled: boolean; scope: string; projectPath?: string }[]; marketplaces(): { name: string; path: string }[];
  addPlugin(id: string, version: string, options?: { enabled?: boolean; scope?: string; projectPath?: string }): void; done(): void;
};

type Plugin = { id: string; version: string; enabled: boolean; scope: string; projectPath?: string };
type State = { plugins: Plugin[]; marketplaces: { name: string; path: string }[] };

export function claudeCli(root: string, args: string[], env: Env, cwd: string): Ran {
  const db = join(root, "state.json");
  appendFileSync(join(root, "calls.log"), `${args.join(" ")}\n`);
  const state = JSON.parse(readFileSync(db, "utf8")) as State;
  const save = () => writeFileSync(db, JSON.stringify(state));
  const marketplace = (dir: string) => JSON.parse(readFileSync(join(dir, ".claude-plugin", "marketplace.json"), "utf8"));
  const [a, b, c] = args;
  if (a === "--version") return ok(`${readFileSync(join(root, "version"), "utf8")} (Claude Code)\n`);
  if (a === "plugin" && b === "list") return ok(`${JSON.stringify(state.plugins)}\n`);
  if (a === "plugin" && b === "marketplace" && c === "list") return ok(`${JSON.stringify(state.marketplaces)}\n`);
  if (a === "plugin" && b === "marketplace" && c === "add") { state.marketplaces.push({ name: marketplace(args[3]!).name, path: args[3]! }); save(); return ok(); }
  if (a === "plugin" && b === "marketplace" && c === "update") return state.marketplaces.some((x) => x.name === args[3]) ? ok() : failed("no such marketplace");
  if (a === "plugin" && b === "marketplace" && c === "remove") { state.marketplaces = state.marketplaces.filter((x) => x.name !== args[3]); save(); return ok(); }
  if (a === "plugin" && ["install", "update", "enable", "uninstall"].includes(b!)) {
    const at = args.indexOf("--scope");
    const scope = at >= 0 ? args[at + 1]! : "user";
    const projectPath = scope === "user" ? undefined : realpathSync(cwd);
    const same = (p: Plugin) => p.id === c && p.scope === scope && p.projectPath === projectPath;
    if (b === "uninstall") state.plugins = state.plugins.filter((p) => !same(p));
    else if (b === "enable") state.plugins.forEach((p) => { if (same(p)) p.enabled = true; });
    else {
      const [name, market] = c!.split("@");
      const listed = state.marketplaces.find((x) => x.name === market);
      const entry = listed && (marketplace(listed.path).plugins as { name: string; version: string }[]).find((p) => p.name === name);
      if (!entry) return failed("not in marketplace");
      state.plugins = state.plugins.filter((p) => !same(p)).concat({ id: c!, version: entry.version, enabled: true, scope, ...(projectPath ? { projectPath } : {}) });
    }
    save();
    return ok();
  }
  return ok(`launched claude SLIRC_CONNECT=${env.SLIRC_CONNECT || ""} args=${args.join(" ")}\n`);
}

export function fakeClaude(options: { version?: string } = {}): FakeClaude {
  const root = mkdtempSync(join(tmpdir(), "slirc-fake-claude-"));
  const home = join(root, "home");
  const project = join(root, "project");
  mkdirSync(home, { recursive: true });
  mkdirSync(project, { recursive: true });
  const db = join(root, "state.json");
  const log = join(root, "calls.log");
  writeFileSync(db, JSON.stringify({ plugins: [], marketplaces: [] }));
  writeFileSync(log, "");
  writeFileSync(join(root, "version"), options.version ?? "2.1.326");
  const forget = fakeBin(root, "claude", import.meta.path, "claudeCli", claudeCli);
  const env = {
    PATH: [join(root, "bin"), "/usr/bin", "/bin"].join(":"), HOME: home, XDG_STATE_HOME: join(root, "state"), XDG_DATA_HOME: join(root, "data"),
    CLAUDE_CONFIG_DIR: join(home, ".claude"), SLIRC_FOLDER: project, SLIRC_CLAUDE_MANAGED_DIR: join(root, "managed"), SLIRC_CLAUDE_RUNTIME: "/usr/bin/true",
  };
  const read = () => JSON.parse(readFileSync(db, "utf8"));
  return {
    root, env,
    calls: () => readFileSync(log, "utf8").split("\n").filter(Boolean),
    plugins: () => read().plugins,
    marketplaces: () => read().marketplaces,
    addPlugin(id, version, options = {}) { const state = read(); state.plugins.push({ id, version, enabled: options.enabled ?? true, scope: options.scope ?? "user", ...(options.projectPath ? { projectPath: options.projectPath } : {}) }); writeFileSync(db, JSON.stringify(state)); },
    done: () => { forget(); rmSync(root, { recursive: true, force: true }); },
  };
}
