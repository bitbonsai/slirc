// The one-off export keeps a tenant's own Notes rows and legacy #t-* thread rows readable after the
// tables leave the schema: read-only, JSON out, counts reported, and nothing else touched.
import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { exportNotesAndLegacyThreads } from "../scripts/export-notes-and-legacy-threads.ts";

const scratch = () => {
  const dir = mkdtempSync(join(tmpdir(), "slirc-export-"));
  return { dir, path: join(dir, "chat.sqlite"), done: () => rmSync(dir, { recursive: true, force: true }) };
};

// The pre-removal schema, so an upgraded database exports exactly what a fresh one no longer has.
const oldSchema = (db: Database) => {
  db.exec(`CREATE TABLE notes (id TEXT PRIMARY KEY, account_id TEXT NOT NULL, body TEXT NOT NULL,
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`);
  db.exec(`CREATE TABLE threads (channel TEXT PRIMARY KEY, parent TEXT NOT NULL, root TEXT NOT NULL,
    title TEXT NOT NULL, url TEXT NOT NULL, root_nick TEXT NOT NULL DEFAULT '',
    root_text TEXT NOT NULL DEFAULT '', root_time TEXT NOT NULL DEFAULT '',
    created_by TEXT NOT NULL, created_at INTEGER NOT NULL, last_activity INTEGER NOT NULL)`);
  db.query("INSERT INTO notes VALUES (?, ?, ?, ?, ?)").run("n1", "acc-eve", "buy milk", 10, 11);
  db.query("INSERT INTO notes VALUES (?, ?, ?, ?, ?)").run("n2", "acc-eve", "line\nwith newline", 12, 13);
  db.query("INSERT INTO notes VALUES (?, ?, ?, ?, ?)").run("n3", "acc-ben", "second account", 14, 14);
  db.query("INSERT INTO threads VALUES ('#t-abc123', '#room', 'root-1', 'Release', 'https://example.com/1', 'eve', 'hi', 't', 'eve', 20, 21)").run();
  db.query("INSERT INTO threads VALUES ('#t-def456', '#room', 'root-2', 'Plan', '', '', '', '', 'ben', 22, 23)").run();
  // A row that is not the legacy channel shape stays out of the export.
  db.query("INSERT INTO threads VALUES ('#room', '', '', 'not a thread', '', '', '', '', 'eve', 24, 24)").run();
};

describe("notes and legacy thread export", () => {
  test("exports every note and legacy thread row, and only those", () => {
    const { path, done } = scratch();
    try {
      const write = new Database(path, { create: true });
      oldSchema(write);
      write.close();

      const read = new Database(path, { readonly: true });
      const exported = exportNotesAndLegacyThreads(read, "2026-11-16T00:00:00.000Z");
      read.close();

      expect(exported.exportedAt).toBe("2026-11-16T00:00:00.000Z");
      expect(exported.notes.map((note) => note.id)).toEqual(["n3", "n1", "n2"]);
      expect(exported.notes[2]).toEqual({ id: "n2", accountId: "acc-eve", body: "line\nwith newline", createdAt: 12, updatedAt: 13 });
      expect(exported.threads.map((thread) => thread.channel)).toEqual(["#t-abc123", "#t-def456"]);
      expect(exported.threads[0]).toEqual({
        channel: "#t-abc123", parent: "#room", root: "root-1", title: "Release", url: "https://example.com/1",
        rootNick: "eve", rootText: "hi", rootTime: "t", createdBy: "eve", createdAt: 20, lastActivity: 21,
      });
    } finally { done(); }
  });

  test("a database without the old tables exports empty lists instead of failing", () => {
    const { path, done } = scratch();
    try {
      const write = new Database(path, { create: true });
      write.exec("CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
      write.close();

      const read = new Database(path, { readonly: true });
      const exported = exportNotesAndLegacyThreads(read);
      const before = read.query("SELECT count(*) AS n FROM sqlite_master WHERE type = 'table'").get() as { n: number };
      read.close();

      expect(exported.notes).toEqual([]);
      expect(exported.threads).toEqual([]);
      expect(before.n).toBe(1);
    } finally { done(); }
  });

  test("the script writes the file it is told to and reports the counts", () => {
    const { dir, path, done } = scratch();
    try {
      const write = new Database(path, { create: true });
      oldSchema(write);
      write.close();
      const out = join(dir, "export.json");
      const result = Bun.spawnSync(["bun", "scripts/export-notes-and-legacy-threads.ts", "--out", out], {
        cwd: join(import.meta.dir, ".."),
        env: { ...process.env, DB_PATH: path },
      });
      expect(result.exitCode).toBe(0);
      expect(result.stderr.toString()).toContain("3 notes, 2 legacy threads");
      expect(existsSync(out)).toBe(true);
      const body = JSON.parse(readFileSync(out, "utf8")) as { notes: unknown[]; threads: unknown[] };
      expect(body.notes).toHaveLength(3);
      expect(body.threads).toHaveLength(2);
    } finally { done(); }
  });
});
