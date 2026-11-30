// A live project the way connecting a repository leaves one: the group row, then the same
// activateGroup that makes its five channels for the maintainer. Import it after any
// mock.module calls, since it loads the routes.
import { db } from "../src/db.ts";
import { createPendingGroup } from "../src/channel-groups.ts";
import { activateGroup } from "../src/routes/channel-groups.ts";

export async function makeProject(input: { slug?: string; name?: string; description?: string; repo?: string; owner?: string; githubId?: string } = {}): Promise<string> {
  const slug = input.slug ?? "halloy";
  const owner = input.owner ?? "bitbonsai";
  const row = db.query("SELECT account_id FROM accounts WHERE nick = ? COLLATE NOCASE").get(owner) as { account_id: string | null } | null;
  if (!row) throw new Error(`makeProject: no account ${owner}`);
  const accountId = row.account_id || `${owner}-id`;
  if (!row.account_id) db.query("UPDATE accounts SET account_id = ? WHERE nick = ? COLLATE NOCASE").run(accountId, owner);
  createPendingGroup({
    slug, name: input.name ?? "Halloy", description: input.description ?? "", repo: input.repo ?? "squidowl/halloy",
    iconUrl: "", githubId: input.githubId ?? "", githubLogin: "", createdBy: accountId,
  });
  await activateGroup(slug);
  return slug;
}
