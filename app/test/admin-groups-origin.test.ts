import { expect, test } from "bun:test";
import { adminGroupConnectedNick } from "@client/admin-groups.ts";

test("the connected line prefers the Slirc nick, then the GitHub login", () => {
  expect(adminGroupConnectedNick({ slug: "myarc", name: "myArc", description: "", repo: "", website: "", status: "active", memberCount: 1, githubLogin: "bitbonsai", githubId: "44185", requestedBy: "bitbonsai", iconUrl: "", channels: [] })).toBe("bitbonsai");
  expect(adminGroupConnectedNick({ slug: "myarc", name: "myArc", description: "", repo: "", website: "", status: "active", memberCount: 1, githubLogin: "casperstorm", githubId: "1", requestedBy: "ada", iconUrl: "", channels: [] })).toBe("ada");
  expect(adminGroupConnectedNick({ slug: "myarc", name: "myArc", description: "", repo: "", website: "", status: "active", memberCount: 1, githubLogin: "casperstorm", githubId: "1", requestedBy: "", iconUrl: "", channels: [] })).toBe("casperstorm");
  expect(adminGroupConnectedNick({ slug: "myarc", name: "myArc", description: "", repo: "", website: "", status: "active", memberCount: 1, githubLogin: "", githubId: "", requestedBy: "", iconUrl: "", channels: [] })).toBe("");
});
