import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Ran } from "../../src/harnesses/run.ts";
import type { Env } from "../../src/harnesses/types.ts";
import { fakeBin, ok } from "./fake-bin.ts";

// A stand-in `pi` on PATH for harness module and CLI tests. It keeps its installed packages in a
// file, prints them the way `pi list` does (source, then the installed folder), and logs every call.
// Like the real one, `install` replaces any entry for the same package, and a failed one changes
// nothing. `notYet`: the first that many installs fail with npm's ETARGET, as right after a
// release. `broken`: every install fails another way. Nothing here touches the real Pi or the
// real home folder.
export type FakePi = { root: string; env: Record<string, string>; calls(): string[]; installed(): string[]; install(source: string, version?: string): void; done(): void };
type Options = { version?: string; notYet?: number; broken?: boolean };
type Entry = { source: string; folder: string };

const bare = (source: string) => source.replace(/^npm:/, "").replace(/@[^@]*$/, "");

function add(root: string, source: string, version?: string, replace = true): void {
  const db = join(root, "packages.json");
  const name = bare(source);
  const folder = join(root, "pkgs", name);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "package.json"), JSON.stringify({ name, version: version ?? (source.match(/@([0-9][^@]*)$/)?.[1] ?? "0.0.0") }));
  const kept = (JSON.parse(readFileSync(db, "utf8")) as Entry[]).filter((entry) => !replace || bare(entry.source) !== name);
  writeFileSync(db, JSON.stringify([...kept, { source, folder }]));
}

export function piCli(root: string, args: string[], env: Env): Ran {
  const db = join(root, "packages.json");
  const options = JSON.parse(readFileSync(join(root, "options.json"), "utf8")) as Options;
  appendFileSync(join(root, "calls.log"), `${args.join(" ")}\n`);
  const packages = JSON.parse(readFileSync(db, "utf8")) as Entry[];
  const [command, target] = args;
  if (command === "--version") return ok(`${options.version ?? "1.5.2"}\n`);
  if (command === "list") return ok(packages.length ? `User packages:\n${packages.map((p) => `  ${p.source}\n    ${p.folder}\n`).join("")}` : "No packages installed.\n");
  if (command === "install") {
    const tries = join(root, "install-tries");
    const n = Number(readFileSync(tries, "utf8")) + 1;
    writeFileSync(tries, String(n));
    if (options.broken) return { status: 1, stdout: "", stderr: "npm error code E404\nError: npm install failed with code 1\n" };
    if (n <= (options.notYet ?? 0)) return { status: 1, stdout: "", stderr: "npm error code ETARGET\nnpm error notarget No matching version found.\n" };
    add(root, target!);
    return ok();
  }
  if (command === "remove") { writeFileSync(db, JSON.stringify(packages.filter((p) => p.source !== target))); return ok(); }
  return ok(`launched pi SLIRC_CONNECT=${env.SLIRC_CONNECT ?? ""}${env.SLIRC_CONNECT_TICKET ? ` ticket=${env.SLIRC_CONNECT_TICKET}` : ""} args=${args.join(" ")}\n`);
}

export function fakePi(options: Options = {}): FakePi {
  const root = mkdtempSync(join(tmpdir(), "slirc-fake-pi-"));
  const home = join(root, "home");
  mkdirSync(home, { recursive: true });
  const db = join(root, "packages.json");
  const log = join(root, "calls.log");
  writeFileSync(db, "[]");
  writeFileSync(log, "");
  writeFileSync(join(root, "install-tries"), "0");
  writeFileSync(join(root, "options.json"), JSON.stringify(options));
  const forget = fakeBin(root, "pi", import.meta.path, "piCli", piCli);
  // PATH holds the fake and the system basics only, so no real pi, node or bun is found by name.
  const env = { PATH: [join(root, "bin"), "/usr/bin", "/bin"].join(":"), HOME: home, XDG_STATE_HOME: join(root, "state"), PI_CODING_AGENT_DIR: join(home, ".pi", "agent") };
  return {
    root, env,
    calls: () => readFileSync(log, "utf8").split("\n").filter(Boolean),
    installed: () => (JSON.parse(readFileSync(db, "utf8")) as Entry[]).map((entry) => entry.source),
    // Adds an entry as it is, beside any other, the way an older Pi or a hand edit could leave it.
    install: (source, version) => add(root, source, version, false),
    done: () => { forget(); rmSync(root, { recursive: true, force: true }); },
  };
}
