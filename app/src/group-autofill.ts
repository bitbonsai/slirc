// Filling a group in from its GitHub repository, so an admin can paste a link and type nothing
// else. GitHub is asked only through github-app.ts (no sign-in, fixed hosts, time limits), and
// everything it returns is text from outside: cleaned, cut to fit and checked like typed input.
//
// The rule is one sentence: what GitHub says only ever lands in a field that is blank. It happens
// when a group is created, when its repository changes, when it is approved and when an admin
// presses Refresh README. Saving an edit does not ask GitHub, so a description or website that an
// admin cleared stays cleared until one of those moments.

import { db } from "./db.ts";
import { cleanLine, cleanLink, descriptionFrom, fillGroupDescription, fillGroupWebsite, validGroupSlug } from "./channel-groups.ts";
import { readmeFirstParagraph, repoFacts, repoReadme, type GithubFetch } from "./github-app.ts";

export type RepoDetails = { name: string; slug: string | null; description: string; website: string };

// What the repository offers for a group's fields, or null when GitHub could not be asked.
// `wantDescription` saves a second request when the caller already has one.
export async function repoDetails(repo: string, options: { github?: GithubFetch; wantDescription?: boolean } = {}): Promise<RepoDetails | null> {
  const facts = await repoFacts(repo, options.github);
  if (!facts) return null;
  let description = descriptionFrom(facts.description);
  // No description on the repository: the README's first paragraph, as plain text.
  if (!description && options.wantDescription !== false) description = descriptionFrom(readmeFirstParagraph(await repoReadme(repo, options.github) ?? ""));
  return {
    name: cleanLine(facts.name.replace(/[\x00-\x1f\x7f]+/g, " "), 40) ?? "",
    // The short name is the repository name in lowercase, with anything else turned into a dash.
    // It is used only when the existing rules accept it as it is; it is never cut or numbered.
    slug: validGroupSlug(facts.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "")),
    description,
    website: cleanLink(facts.homepage) ?? "",
  };
}

// Fills the group's blank description and website from its repository. Does nothing, and asks
// GitHub nothing, when neither is blank or the group has no repository. Never throws.
export async function fillGroupBlanks(slug: string, options: { github?: GithubFetch } = {}): Promise<void> {
  try {
    const row = db.query("SELECT repo_full_name, description, website FROM channel_groups WHERE slug = ?").get(slug) as { repo_full_name: string; description: string; website: string } | null;
    if (!row || !row.repo_full_name || (row.description && row.website)) return;
    const details = await repoDetails(row.repo_full_name, { github: options.github, wantDescription: !row.description });
    // The group can be gone, or point at another repository, by the time GitHub answers.
    const current = db.query("SELECT repo_full_name FROM channel_groups WHERE slug = ?").get(slug) as { repo_full_name: string } | null;
    if (!details || !current || current.repo_full_name !== row.repo_full_name) return;
    if (details.description) fillGroupDescription(slug, details.description);
    if (details.website) fillGroupWebsite(slug, details.website);
  } catch (error) {
    console.error(`filling group ${slug} from GitHub failed:`, error instanceof Error ? error.message : error);
  }
}
