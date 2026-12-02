import { afterEach, expect, test } from "bun:test";
import { createAdminGroups } from "@client/admin-groups.ts";

const realClipboard = navigator.clipboard;
const realLocation = globalThis.location;
afterEach(() => {
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: realClipboard });
  Object.defineProperty(globalThis, "location", { configurable: true, value: realLocation });
});

test("an active project's badge URL and Copy write the README Markdown", async () => {
  const writes: string[] = [];
  Object.defineProperty(globalThis, "location", { configurable: true, value: { origin: "https://app.slirc.org" } });
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: async (text: string) => { writes.push(text); } },
  });
  const groups = createAdminGroups((value) => value, { request: async () => ({}), refresh() {} });
  const group = { slug: "myarc", name: "myArc", description: "", repo: "bitbonsai/myarc", website: "", status: "active", memberCount: 1, githubLogin: "bitbonsai", githubId: "1", requestedBy: "ada", iconUrl: "", channels: [] };
  expect(groups.badgeSrc(group)).toBe("https://app.slirc.org/api/groups/myarc/badge");
  expect(groups.badgePage(group)).toBe("https://app.slirc.org/#myarc-general");
  await groups.copyBadge(group);
  expect(writes).toEqual(["[![Chat on Slirc](https://app.slirc.org/api/groups/myarc/badge)](https://app.slirc.org/#myarc-general)"]);
  expect(groups.badgeCopied).toBe("myarc");
});
