import { expect, test } from "bun:test";
import { Glob } from "bun";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const APP = join(import.meta.dir, "..");
const LIMITS: { dir: string; suffix: string; only?: string; max: number }[] = [
  { dir: "client", suffix: ".ts", only: "runtime.ts", max: 800 },
  { dir: "src", suffix: ".ts", only: "server.ts", max: 450 },
  { dir: "src/routes", suffix: ".ts", max: 750 },
  { dir: "client/core", suffix: ".ts", max: 550 },
  { dir: "client/features", suffix: ".ts", max: 400 },
  { dir: "styles", suffix: ".css", max: 320 },
];

const lineCount = (path: string) => readFileSync(path, "utf8").split("\n").length - 1;

test("source files stay under their line limit", () => {
  const over: string[] = [];
  for (const { dir, suffix, only, max } of LIMITS) {
    const names = readdirSync(join(APP, dir)).filter((name) => (only ? name === only : name.endsWith(suffix)));
    expect(names.length, `nothing found in ${dir}`).toBeGreaterThan(0);
    for (const name of names) {
      const count = lineCount(join(APP, dir, name));
      if (count > max) over.push(`${dir}/${name} has ${count} lines, limit ${max}`);
    }
  }
  expect(over).toEqual([]);
});

const TABLE_CEILING = 52;
const ENV_VAR_CEILING = 79;

test("the app declares no new database tables", async () => {
  let count = 0;
  for await (const file of new Glob("**/*.ts").scan({ cwd: join(APP, "src") })) {
    count += readFileSync(join(APP, "src", file), "utf8").match(/CREATE (VIRTUAL )?TABLE/g)?.length ?? 0;
  }
  expect(count).toBeLessThanOrEqual(TABLE_CEILING);
});

test("the env reference documents no new variables", () => {
  const doc = readFileSync(join(APP, "..", "docs", "env-reference.md"), "utf8");
  const variables = new Set(doc.match(/^\| ?`[A-Z][A-Z0-9_]+`/gm)?.map((row) => row.replaceAll("`", "").replace(/^\| ?/, "")) ?? []);
  expect(variables.size).toBeLessThanOrEqual(ENV_VAR_CEILING);
});
