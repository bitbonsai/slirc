import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Ran } from "../../src/harnesses/run.ts";
import { fakeBin, ok } from "./fake-bin.ts";

// A stand-in `opencode` on PATH for the OpenCode module tests. It answers `--version` and
// `reload`, and logs every call. `failReload()` makes reload exit 1. A built plugin folder sits
// in `source`, which SLIRC_OPENCODE_SOURCE points at.
export function opencodeCli(root: string, args: string[]): Ran {
  appendFileSync(join(root, "calls.log"), `${args.join(" ")}\n`);
  if (args[0] === "--version") return ok(`opencode v${readFileSync(join(root, "version"), "utf8")}\n`);
  if (args[0] === "reload") return existsSync(join(root, "reload-fails")) ? { status: 1, stdout: "", stderr: "" } : ok("Configuration reloaded\n");
  return ok();
}

export function fakeOpencode(version = "2.3.2") {
  const root = mkdtempSync(join(tmpdir(), "slirc-fake-opencode-"));
  writeFileSync(join(root, "version"), version);
  writeFileSync(join(root, "calls.log"), "");
  const forget = fakeBin(root, "opencode", import.meta.path, "opencodeCli", opencodeCli);
  const source = join(root, "built");
  mkdirSync(source, { recursive: true });
  writeFileSync(join(source, "package.json"), JSON.stringify({ name: "slirc-agent-opencode", version: "3.1.2" }));
  writeFileSync(join(source, "index.js"), "export default {}\n");
  writeFileSync(join(source, "tui.js"), "export default {}\n");
  const env = { PATH: [join(root, "bin"), "/usr/bin", "/bin"].join(":"), HOME: join(root, "home"), XDG_CONFIG_HOME: join(root, "config"), SLIRC_OPENCODE_SOURCE: source };
  return {
    root, env, source,
    calls: () => readFileSync(join(root, "calls.log"), "utf8").split("\n").filter(Boolean),
    failReload: () => writeFileSync(join(root, "reload-fails"), ""),
    done: () => { forget(); rmSync(root, { recursive: true, force: true }); },
  };
}
