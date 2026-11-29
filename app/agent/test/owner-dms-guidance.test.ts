// Every harness tells agents to cite links, images and GIFs from the owner's DMs as markdown links,
// so the owner gets something to click instead of "you shared a GIF".
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const HARNESSES = ["claude/mod/hooks/register.ts", "codex/mcp.ts", "opencode/plugin.ts", "pi/extension.ts"];

test("each slirc_owner_dms description asks for markdown links", () => {
  for (const file of HARNESSES) {
    const source = readFileSync(new URL(`../src/harnesses/${file}`, import.meta.url), "utf8");
    const line = source.split("\n").find((text) => /OWNER_DMS = |slirc_owner_dms: '|description: "Read the owner's DMs/.test(text)) ?? "";
    expect(line, file).toContain("cite it as a markdown link with its URL, like [the GIF](url) or [image](url)");
  }
});
