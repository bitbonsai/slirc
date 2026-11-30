// A group's README: fetched once by this server from the public repository (github-app.ts),
// rendered here to safe HTML (readme-render.ts) and kept in SQLite for the intro card at the top
// of #<slug>-general. No browser asks GitHub for it, and no browser is handed the README's own
// text to interpret: the card inserts only the HTML built here. At most 200 KB of source
// (README_MAX_BYTES). Any failure means no card, never an error for whoever made the group.

import { db } from "./db.ts";
import { repoReadme, type GithubFetch } from "./github-app.ts";
import { renderReadme } from "./readme-render.ts";

export type StoredReadme = { repo: string; html: string; preview: string; more: boolean; version: number };

export function storedGroupReadme(slug: string): StoredReadme | null {
  const row = db.query(`SELECT r.repo, r.html, r.preview_html, r.more, r.fetched_at FROM group_readmes r
    JOIN channel_groups g ON g.slug = r.slug AND g.repo_full_name = r.repo COLLATE NOCASE WHERE r.slug = ?`).get(slug) as { repo: string; html: string; preview_html: string; more: number; fetched_at: number } | null;
  return row ? { repo: row.repo, html: row.html, preview: row.preview_html, more: !!row.more, version: row.fetched_at } : null;
}

export function forgetGroupReadme(slug: string): void {
  db.query("DELETE FROM group_readmes WHERE slug = ?").run(slug);
}

// Reads the README again, renders and stores it, or clears it when there is nothing to show.
// Resolves true when the group has one afterwards. It never throws: no README is an ordinary
// outcome, and so is a runtime that cannot render one.
export async function refreshGroupReadme(slug: string, options: { github?: GithubFetch; now?: number } = {}): Promise<boolean> {
  try {
    const row = db.query("SELECT repo_full_name FROM channel_groups WHERE slug = ?").get(slug) as { repo_full_name: string } | null;
    if (!row) return false;
    const markdown = row.repo_full_name ? await repoReadme(row.repo_full_name, options.github) : null;
    // The group can be gone, or point at another repository, by the time GitHub answers.
    const current = db.query("SELECT repo_full_name FROM channel_groups WHERE slug = ?").get(slug) as { repo_full_name: string } | null;
    if (!current || current.repo_full_name !== row.repo_full_name) return false;
    const rendered = markdown ? renderReadme(markdown, row.repo_full_name) : null;
    if (!markdown || !rendered) { forgetGroupReadme(slug); return false; }
    db.query(`INSERT INTO group_readmes (slug, repo, markdown, html, preview_html, more, fetched_at) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(slug) DO UPDATE SET repo = excluded.repo, markdown = excluded.markdown, html = excluded.html, preview_html = excluded.preview_html, more = excluded.more, fetched_at = excluded.fetched_at`)
      .run(slug, row.repo_full_name, markdown, rendered.html, rendered.preview, rendered.more ? 1 : 0, options.now ?? Date.now());
    return true;
  } catch (error) {
    console.error(`group README for ${slug} failed:`, error instanceof Error ? error.message : error);
    return false;
  }
}
