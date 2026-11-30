import "./fixture.ts";

import { mkdtempSync, readFileSync, statSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "bun:test";

// The operator's export command: its arguments, the file it writes and the file it will not replace.
const { exportGroupToFile, parseExportArgs } = await import("../src/group-export-file.ts");
const work = mkdtempSync(join(tmpdir(), "slirc-export-file-test-"));

// Stands in for buildGroupExport: a small file in a temp place, and a note of how it was called.
function fakeBuild(fail = false) {
  const calls: string[] = [];
  let cleaned = 0;
  const build = async (slug: string, options: { host: string }) => {
    calls.push(`${slug} ${options.host}`);
    if (fail) throw new Error("Reading #halloy-prs timed out.");
    const path = join(work, `built-${Math.random().toString(16).slice(2)}.zip`);
    writeFileSync(path, "zip bytes");
    return { path, filename: "x.zip", manifest: { channels: [{ channel: "#halloy-general", messages: 7 }] }, cleanup: async () => { cleaned += 1; } };
  };
  return { build: build as never, calls, cleaned: () => cleaned };
}

test("the command line is <slug> --out <path>, in either order, and nothing else", () => {
  expect(parseExportArgs(["halloy", "--out", "/tmp/x.zip"])).toEqual({ slug: "halloy", out: "/tmp/x.zip" });
  expect(parseExportArgs(["--out", "/tmp/x.zip", "halloy"])).toEqual({ slug: "halloy", out: "/tmp/x.zip" });
  for (const bad of [[], ["halloy"], ["--out", "/tmp/x.zip"], ["halloy", "--out"], ["halloy", "other", "--out", "x"], ["halloy", "--out", "a", "--out", "b"], ["halloy", "--out", "x", "--force"], ["--help"]]) {
    expect(parseExportArgs(bad)).toBeNull();
  }
});

test("the zip is written for its owner only, and the manifest comes back", async () => {
  const out = join(work, "halloy.zip");
  const fake = fakeBuild();
  const manifest = await exportGroupToFile({ slug: "halloy", out }, { host: "chat.example.test", build: fake.build });
  expect(manifest).toEqual({ channels: [{ channel: "#halloy-general", messages: 7 }] });
  expect(fake.calls).toEqual(["halloy chat.example.test"]);
  expect(readFileSync(out, "utf8")).toBe("zip bytes");
  expect(statSync(out).mode & 0o777).toBe(0o600);
  expect(fake.cleaned()).toBe(1);
});

test("an existing file is never replaced, and the export is not even built", async () => {
  const out = join(work, "taken.zip");
  writeFileSync(out, "keep me");
  const fake = fakeBuild();
  await expect(exportGroupToFile({ slug: "halloy", out }, { host: "h", build: fake.build })).rejects.toThrow("already exists");
  expect(readFileSync(out, "utf8")).toBe("keep me");
  expect(fake.calls).toEqual([]);
});

test("a failed export leaves no file, and an unwritable path cleans up", async () => {
  const out = join(work, "failed.zip");
  await expect(exportGroupToFile({ slug: "halloy", out }, { host: "h", build: fakeBuild(true).build })).rejects.toThrow("timed out");
  expect(existsSync(out)).toBe(false);
  const fake = fakeBuild();
  await expect(exportGroupToFile({ slug: "halloy", out: join(work, "no-such-dir", "x.zip") }, { host: "h", build: fake.build })).rejects.toThrow("Could not write");
  expect(fake.cleaned()).toBe(1);
  // The real builder refuses a group that does not exist.
  await expect(exportGroupToFile({ slug: "nope", out: join(work, "nope.zip") }, { host: "h" })).rejects.toThrow("project not found");
  expect(existsSync(join(work, "nope.zip"))).toBe(false);
});

test("the script itself exits 2 on a wrong command line, before touching anything", async () => {
  const run = Bun.spawnSync(["bun", "scripts/export-group.ts", "halloy"], { cwd: join(import.meta.dir, ".."), env: { ...process.env, DB_PATH: ":memory:" }, stderr: "pipe", stdout: "pipe" });
  expect(run.exitCode).toBe(2);
  expect(run.stderr.toString()).toContain("usage: export-group.ts <slug> --out <path>");
  const missing = Bun.spawnSync(["bun", "scripts/export-group.ts", "nope", "--out", join(work, "script.zip")], { cwd: join(import.meta.dir, ".."), env: { ...process.env, DB_PATH: ":memory:" }, stderr: "pipe", stdout: "pipe" });
  expect(missing.exitCode).toBe(1);
  expect(missing.stderr.toString()).toContain("export failed: project not found");
  expect(existsSync(join(work, "script.zip"))).toBe(false);
});
