// slirc_owner_dm_draft is offered by every harness, and the Codex and Claude listeners route it.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { TOOLS } from "../src/harnesses/codex/mcp.ts";

const src = (path: string) => readFileSync(new URL(`../src/${path}`, import.meta.url), "utf8");

test("Codex lists slirc_owner_dm_draft with nick and text required", () => {
  const tool = TOOLS.find((item) => item.name === "slirc_owner_dm_draft")!;
  expect(tool.route).toBe("/owner-dm-draft");
  expect(tool.inputSchema.required).toEqual(["nick", "text"]);
  expect(tool.description).toContain("it never sends");
});

test("Claude registers, allows and forwards slirc_owner_dm_draft; both listeners serve its route", () => {
  const register = src("harnesses/claude/mod/hooks/register.ts");
  expect(register).toMatch(/const TOOLS = \[[^\]]*'slirc_owner_dm_draft'/);
  expect(register).toContain("on('tool.check', { tool: 'mcp__slirc__slirc_owner_dm_draft' } as any, allow)");
  expect(register).toContain("on('tool.call', { tool: 'mcp__slirc__slirc_owner_dm_draft' } as any, serveOwnerDmDraft)");
  for (const listener of ["harnesses/claude/listener.ts", "harnesses/codex/listener.ts"]) expect(src(listener)).toContain('"/owner-dm-draft": async');
});
