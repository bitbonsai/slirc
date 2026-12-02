import { db } from "./db.ts";

// The welcomes table is unused (the old unverified-newcomer greeter and daily G'day helper were
// retired); it stays so existing rows are not dropped.
db.exec(`CREATE TABLE IF NOT EXISTS welcomes (
  nick TEXT PRIMARY KEY COLLATE NOCASE,
  started_at INTEGER NOT NULL,
  greeted_at INTEGER,
  last_line_at INTEGER NOT NULL,
  replies INTEGER NOT NULL DEFAULT 0,
  closed INTEGER NOT NULL DEFAULT 0
)`);

export const openRoom = () => (process.env.OPEN_CHAT_ROOM || "#open-chat").toLowerCase();
