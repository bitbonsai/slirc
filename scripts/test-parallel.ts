import { Glob } from "bun";
import { statSync } from "node:fs";
import { availableParallelism } from "node:os";
import { resolve } from "node:path";

const root = resolve(import.meta.dir, "..");
const concurrency = Math.max(1, Number(process.env.SLIRC_TEST_CONCURRENCY) || Math.min(10, Math.max(6, availableParallelism())));

type Job = { cwd: string; files: string[]; weight: number };

const ISOLATION_RE = /\b(?:fixture\.ts|src\/server\.ts|src\/db\.ts|process\.env|process\.chdir|globalThis|fake-indexeddb|document\.|window\.)/;

async function needsAgentBuild(): Promise<boolean> {
  const agentRoot = resolve(root, "app/agent");
  let oldestDist = Infinity;
  for (const rel of ["dist/slirc-agent.js", "dist/pi-extension.js"]) {
    try { oldestDist = Math.min(oldestDist, statSync(resolve(agentRoot, rel)).mtimeMs); }
    catch { return true; }
  }
  for await (const rel of new Glob("src/**/*.ts").scan({ cwd: agentRoot })) {
    if (rel.endsWith(".test.ts")) continue;
    if (statSync(resolve(agentRoot, rel)).mtimeMs > oldestDist) return true;
  }
  return false;
}

async function jobs(): Promise<{ list: Job[]; fileCount: number }> {
  const appFiles = (await Array.fromAsync(new Glob("test/*.test.ts").scan({ cwd: resolve(root, "app") }))).sort();
  const agentFiles = (await Array.fromAsync(new Glob("test/*.test.ts").scan({ cwd: resolve(root, "app/agent") }))).sort();
  const harnessFiles = (await Array.fromAsync(new Glob("src/harnesses/*/*.test.ts").scan({ cwd: resolve(root, "app/agent") }))).sort();

  const list: Job[] = [];
  const pureApp: string[] = [];

  for (const file of agentFiles) {
    const size = statSync(resolve(root, "app/agent", file)).size;
    list.push({ cwd: "app/agent", files: [file], weight: size + 20_000 });
  }
  for (const file of harnessFiles) {
    const size = statSync(resolve(root, "app/agent", file)).size;
    list.push({ cwd: "app/agent", files: [file], weight: size + 10_000 });
  }
  for (const file of appFiles) {
    const full = resolve(root, "app", file);
    const text = await Bun.file(full).text();
    if (!ISOLATION_RE.test(text)) {
      pureApp.push(file);
    } else {
      list.push({ cwd: "app", files: [file], weight: text.length });
    }
  }
  for (let i = 0; i < pureApp.length; i += 8) {
    list.push({ cwd: "app", files: pureApp.slice(i, i + 8), weight: 8_000 });
  }
  list.push({ cwd: "native", files: [], weight: 5_000 });
  list.sort((a, b) => b.weight - a.weight);

  return { list, fileCount: appFiles.length + agentFiles.length + harnessFiles.length + 1 };
}

const label = (job: Job) => (job.files.length ? job.files.map((f) => `${job.cwd}/${f}`).join(", ") : job.cwd);

async function run(job: Job): Promise<{ job: Job; ok: boolean; output: string }> {
  const proc = Bun.spawn(["bun", "test", ...job.files], {
    cwd: resolve(root, job.cwd),
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { job, ok: code === 0, output: `${stdout}${stderr}` };
}

if (await needsAgentBuild()) {
  const build = Bun.spawn(["bun", "run", "build"], { cwd: resolve(root, "app/agent"), stdout: "inherit", stderr: "inherit" });
  if ((await build.exited) !== 0) {
    console.error("agent build failed");
    process.exit(1);
  }
}

const { list: queue, fileCount } = await jobs();
const failures: Job[] = [];
let next = 0;
const started = performance.now();

await Promise.all(Array.from({ length: Math.min(concurrency, queue.length) }, async () => {
  while (next < queue.length) {
    const job = queue[next++]!;
    const result = await run(job);
    if (!result.ok) {
      failures.push(job);
      console.log(`\n${"=".repeat(72)}\nFAIL ${label(job)}\n${"=".repeat(72)}\n${result.output}`);
    }
  }
}));

const seconds = ((performance.now() - started) / 1000).toFixed(1);
if (failures.length) {
  console.error(`\n${failures.length} of ${queue.length} test jobs (${fileCount} files) failed in ${seconds}s:`);
  for (const job of failures) console.error(`  ${label(job)}`);
  process.exit(1);
}
console.log(`\n${fileCount} test files passed in ${seconds}s (${concurrency} at a time).`);
