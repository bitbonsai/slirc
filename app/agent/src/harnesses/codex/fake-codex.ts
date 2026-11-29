import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Ran } from "../run.ts";
import type { Env } from "../types.ts";
import { failed, fakeBin, ok } from "../../../test/support/fake-bin.ts";

// A stand-in `codex` on PATH for the Codex module and runtime tests. It answers the plugin
// commands the module runs, keeps marketplaces and plugins in a file, reads plugin versions from
// the added marketplace folder, records `codex queue` messages, and logs every call. Nothing here
// touches the real Codex.
export type FakeCodex = {
  root: string; env: Record<string, string>; calls(): string[]; queued(): { thread: string; message: string }[];
  plugins(): { pluginId: string; version: string; enabled: boolean }[]; marketplaces(): { name: string; root: string }[];
  addServer(name: string, transport: { type: string; command: string; args: string[] }): void; servers(): Record<string, unknown>; done(): void;
};

type State = { plugins: { pluginId: string; version: string; enabled: boolean }[]; marketplaces: { name: string; root: string }[]; queued: { thread: string; message: string }[]; mcp?: Record<string, unknown> };

export function codexCli(root: string, args: string[], env: Env): Ran {
  const db = join(root, "state.json");
  appendFileSync(join(root, "calls.log"), `${args.join(" ")}\n`);
  const state = JSON.parse(readFileSync(db, "utf8")) as State;
  const save = () => writeFileSync(db, JSON.stringify(state));
  const [a, b, c, d] = args;
  if (a === "--version") return ok(`codex-cli ${readFileSync(join(root, "version"), "utf8")}\n`);
  if (a === "plugin" && b === "list") return ok(`${JSON.stringify({ installed: state.plugins.map((p) => ({ ...p, installed: true })), available: [] })}\n`);
  if (a === "plugin" && b === "marketplace" && c === "list") return ok(`${JSON.stringify({ marketplaces: state.marketplaces })}\n`);
  if (a === "plugin" && b === "marketplace" && c === "add") {
    const name = JSON.parse(readFileSync(join(d!, ".agents", "plugins", "marketplace.json"), "utf8")).name;
    if (state.marketplaces.some((m) => m.name === name)) return failed("marketplace already added");
    state.marketplaces.push({ name, root: d! }); save(); return ok();
  }
  if (a === "plugin" && b === "marketplace" && c === "remove") { state.marketplaces = state.marketplaces.filter((m) => m.name !== d); save(); return ok(); }
  if (a === "plugin" && b === "add") {
    const [name, market] = c!.split("@");
    const m = state.marketplaces.find((x) => x.name === market);
    if (!m) return failed("no such marketplace");
    const manifest = JSON.parse(readFileSync(join(m.root, name!, ".codex-plugin", "plugin.json"), "utf8"));
    state.plugins = state.plugins.filter((p) => p.pluginId !== c).concat({ pluginId: c!, version: manifest.version, enabled: true }); save(); return ok();
  }
  if (a === "plugin" && b === "remove") { state.plugins = state.plugins.filter((p) => p.pluginId !== c); save(); return ok(); }
  if (a === "mcp" && b === "get") {
    const server = state.mcp?.[c!];
    // Like Codex, a missing server is an error message with exit 0.
    return server ? ok(`${JSON.stringify({ name: c, transport: server })}\n`) : { status: 0, stdout: "", stderr: `Error: No MCP server named '${c}' found.\n` };
  }
  if (a === "mcp" && b === "remove") { if (state.mcp) delete state.mcp[c!]; save(); return ok(); }
  if (a === "queue") {
    if (env.FAKE_CODEX_QUEUE_FAIL) return failed("thread not found");
    state.queued.push({ thread: args[args.indexOf("--thread") + 1]!, message: args[args.indexOf("--message") + 1]! }); save();
    return ok("Queued message\n");
  }
  return ok(`launched codex args=${args.join(" ")}\n`);
}

export function fakeCodex(options: { version?: string } = {}): FakeCodex {
  const root = mkdtempSync(join(tmpdir(), "slirc-fake-codex-"));
  const home = join(root, "home");
  mkdirSync(home, { recursive: true });
  const db = join(root, "state.json");
  const log = join(root, "calls.log");
  writeFileSync(db, JSON.stringify({ plugins: [], marketplaces: [], queued: [] }));
  writeFileSync(log, "");
  writeFileSync(join(root, "version"), options.version ?? "0.170.0");
  const forget = fakeBin(root, "codex", import.meta.path, "codexCli", codexCli);
  const env = {
    PATH: [join(root, "bin"), "/usr/bin", "/bin"].join(":"), HOME: home, XDG_STATE_HOME: join(root, "state"), XDG_DATA_HOME: join(root, "data"),
    CODEX_HOME: join(home, ".codex"), SLIRC_CODEX_RUNTIME: "/usr/bin/true",
  };
  const read = () => JSON.parse(readFileSync(db, "utf8"));
  return {
    root, env,
    calls: () => readFileSync(log, "utf8").split("\n").filter(Boolean),
    queued: () => read().queued,
    plugins: () => read().plugins,
    marketplaces: () => read().marketplaces,
    addServer(name, transport) { const state = read(); state.mcp = { ...(state.mcp ?? {}), [name]: transport }; writeFileSync(db, JSON.stringify(state)); },
    servers: () => read().mcp ?? {},
    done: () => { forget(); rmSync(root, { recursive: true, force: true }); },
  };
}
