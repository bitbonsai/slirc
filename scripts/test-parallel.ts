// The full test run: one Bun process per test file, a few files at a time.
//
// One file per process is not optional. `app/test/fixture.ts` pins env before the app loads,
// `app/src/db.ts` opens a module-level database at import, and client tests install browser
// globals, so a single process shares one database, one module graph and one set of globals and
// reports hundreds of false failures. Parallelism only changes how many isolated processes run at
// once; each file's output is buffered and printed whole so failures stay readable.
import { Glob } from "bun";
import { resolve } from "node:path";

const root = resolve(import.meta.dir, "..");
const concurrency = Math.max(1, Number(process.env.SLIRC_TEST_CONCURRENCY) || 6);

type Job = { cwd: string; file: string };

async function jobs(): Promise<Job[]> {
  const app = new Glob("test/*.test.ts").scan({ cwd: resolve(root, "app") });
  const agent = new Glob("test/*.test.ts").scan({ cwd: resolve(root, "app/agent") });
  const harnesses = new Glob("src/harnesses/*/*.test.ts").scan({ cwd: resolve(root, "app/agent") });
  const list: Job[] = [];
  for (const file of await Array.fromAsync(app).then((files) => files.sort())) list.push({ cwd: "app", file });
  for (const file of await Array.fromAsync(agent).then((files) => files.sort())) list.push({ cwd: "app/agent", file });
  for (const file of await Array.fromAsync(harnesses).then((files) => files.sort())) list.push({ cwd: "app/agent", file });
  list.push({ cwd: "native", file: "" });
  return list;
}

const label = (job: Job) => (job.file ? `${job.cwd}/${job.file}` : job.cwd);

async function run(job: Job): Promise<{ job: Job; ok: boolean; output: string }> {
  const proc = Bun.spawn(["bun", "test", ...(job.file ? [job.file] : [])], {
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

const build = Bun.spawn(["bun", "run", "build"], { cwd: resolve(root, "app/agent"), stdout: "inherit", stderr: "inherit" });
if ((await build.exited) !== 0) {
  console.error("agent build failed");
  process.exit(1);
}

const queue = await jobs();
const failures: Job[] = [];
let next = 0;
const started = performance.now();

await Promise.all(Array.from({ length: Math.min(concurrency, queue.length) }, async () => {
  while (next < queue.length) {
    const job = queue[next++];
    const result = await run(job);
    if (!result.ok) {
      failures.push(job);
      console.log(`\n${"=".repeat(72)}\nFAIL ${label(job)}\n${"=".repeat(72)}\n${result.output}`);
    }
  }
}));

const seconds = ((performance.now() - started) / 1000).toFixed(1);
if (failures.length) {
  console.error(`\n${failures.length} of ${queue.length} test files failed in ${seconds}s:`);
  for (const job of failures) console.error(`  ${label(job)}`);
  process.exit(1);
}
console.log(`\n${queue.length} test files passed in ${seconds}s (${concurrency} at a time).`);
