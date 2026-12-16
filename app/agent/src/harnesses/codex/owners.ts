import { execFile } from "node:child_process";
import { existsSync, readlinkSync, realpathSync } from "node:fs";
import { basename } from "node:path";

export type Proc = { pid: number; argv: string[]; cwd?: string };

const NOT_TUI = new Set(["app-server", "exec", "e", "queue", "plugin", "mcp", "mcp-server", "login", "logout", "debug", "sandbox", "apply", "a",
  "completion", "features", "doctor", "update", "cloud", "exec-server", "archive", "delete", "unarchive", "review", "help", "remote-control", "app"]);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const isTui = (argv: string[]) => basename(argv[0] ?? "") === "codex" && !NOT_TUI.has(argv.slice(1).find((arg) => !arg.startsWith("-")) ?? "")
  && !argv.includes("--no-daemon");

export function owners(threadId: string, cwd: string, procs: Proc[], byFolder = true): number[] {
  const tuis = procs.filter((proc) => isTui(proc.argv));
  const named = tuis.filter((proc) => proc.argv.includes(threadId));
  if (named.length || !byFolder) return named.map((proc) => proc.pid);
  const folder = real(cwd);

  return tuis.filter((proc) => !proc.argv.some((arg) => UUID.test(arg) && arg !== threadId) && proc.cwd && real(proc.cwd) === folder).map((proc) => proc.pid);
}

const real = (path: string) => { try { return realpathSync(path); } catch { return path; } };

const output = (bin: string, args: string[], timeout = 5_000) => new Promise<{ ok: boolean; out: string }>((done) =>
  execFile(bin, args, { encoding: "utf8", timeout }, (error, stdout) => done({ ok: !error, out: String(stdout ?? "") })));

export async function codexProcesses(lsof = existsSync("/usr/sbin/lsof") ? "/usr/sbin/lsof" : "lsof"): Promise<Proc[] | undefined> {
  const listed = await output("ps", ["-xo", "pid=,command="]);
  if (!listed.ok) return undefined;
  const listing = listed.out;
  const procs = listing.split("\n").map((line) => /^\s*(\d+)\s+(.*)$/.exec(line)).filter((match): match is RegExpExecArray => !!match)
    .map(([, pid, command]) => ({ pid: Number(pid), argv: command.split(/\s+/) }))
    .filter((proc) => basename(proc.argv[0]) === "codex");

  const tuis = procs.filter((proc) => isTui(proc.argv));
  if (!tuis.length) return procs;

  if (process.platform === "linux") {
    for (const proc of tuis) { try { proc.cwd = readlinkSync(`/proc/${proc.pid}/cwd`); } catch {} }
    return procs;
  }

  const { out } = await output(lsof, ["-a", "-d", "cwd", "-p", tuis.map((proc) => proc.pid).join(","), "-Fpn"], 20_000);
  if (!out) return undefined;
  let pid = 0;
  for (const line of out.split("\n")) {
    if (line.startsWith("p")) pid = Number(line.slice(1));
    else if (line.startsWith("n")) { const proc = tuis.find((item) => item.pid === pid); if (proc) proc.cwd = line.slice(1); }
  }

  if (!tuis.some((proc) => proc.cwd)) return undefined;
  return procs;
}
