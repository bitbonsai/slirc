// One-off: export the private Notes scratchpad and the legacy #t-* channel threads before those
// tables leave the schema, so a tenant's own rows stay readable outside Slirc.
//
//   podman exec -w /app <app> bun scripts/export-notes-and-legacy-threads.ts
//   podman exec -w /app <app> bun scripts/export-notes-and-legacy-threads.ts --out /tmp/notes.json
//
// Read-only: opens DB_PATH, reads a table only if it still exists, and writes one JSON document
// (stdout without --out, a summary on stderr so stdout stays pipeable). Legacy threads keep the old
// `#t-<6>` channel shape; reply threads live in reply_* tables and are untouched.
import { Database } from "bun:sqlite";
import { writeFileSync } from "node:fs";

const LEGACY_THREAD = /^#t-[a-z0-9]{6}$/i;

export type ExportedNote = { id: string; accountId: string; body: string; createdAt: number; updatedAt: number };
export type ExportedThread = {
  channel: string; parent: string; root: string; title: string; url: string;
  rootNick: string; rootText: string; rootTime: string; createdBy: string; createdAt: number; lastActivity: number;
};
export type NotesThreadsExport = { exportedAt: string; notes: ExportedNote[]; threads: ExportedThread[] };

const tableExists = (db: Database, table: string): boolean =>
  !!db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table);

export function exportNotesAndLegacyThreads(db: Database, exportedAt = new Date().toISOString()): NotesThreadsExport {
  const notes = tableExists(db, "notes")
    ? (db.query("SELECT * FROM notes ORDER BY account_id, created_at, rowid").all() as any[]).map((row) => ({
        id: String(row.id), accountId: String(row.account_id), body: String(row.body),
        createdAt: Number(row.created_at), updatedAt: Number(row.updated_at),
      }))
    : [];
  const threads = tableExists(db, "threads")
    ? (db.query("SELECT * FROM threads ORDER BY channel").all() as any[])
        .filter((row) => LEGACY_THREAD.test(String(row.channel)))
        .map((row) => ({
          channel: String(row.channel), parent: String(row.parent), root: String(row.root),
          title: String(row.title), url: String(row.url ?? ""), rootNick: String(row.root_nick ?? ""),
          rootText: String(row.root_text ?? ""), rootTime: String(row.root_time ?? ""),
          createdBy: String(row.created_by), createdAt: Number(row.created_at), lastActivity: Number(row.last_activity),
        }))
    : [];
  return { exportedAt, notes, threads };
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const outIndex = args.indexOf("--out");
  const out = outIndex >= 0 ? args[outIndex + 1] : undefined;
  if (outIndex >= 0 && !out) {
    console.error("usage: export-notes-and-legacy-threads.ts [--out <path>]");
    process.exit(2);
  }
  const path = process.env.DB_PATH || "/data/chat.sqlite";
  let db: Database;
  try {
    db = new Database(path, { readonly: true });
  } catch (error) {
    console.error(`cannot open ${path} read-only: ${error instanceof Error ? error.message : error}`);
    process.exit(1);
  }
  const exported = exportNotesAndLegacyThreads(db);
  const json = `${JSON.stringify(exported, null, 2)}\n`;
  if (out) writeFileSync(out, json, { mode: 0o600 });
  else process.stdout.write(json);
  const summary = `${path}: ${exported.notes.length} notes, ${exported.threads.length} legacy threads`;
  console.error(out ? `${summary}\nWritten to ${out}` : summary);
}
