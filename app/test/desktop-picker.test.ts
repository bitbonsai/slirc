// The Mac app's own workspace picker (desktop/Slirc/Picker), shown where no signed-in page can
// open the web client's workspace dialog. It draws rows with the dialog's workspace marks and lets
// the app check every address.
import { expect, test } from "bun:test";
import { assets, nativeAssets } from "../../desktop/picker-assets.ts";
import { WORKSPACE_PALETTE } from "../client/workspace-mark.ts";

const picker = new URL("../../desktop/Slirc/Picker/", import.meta.url);
await import(new URL("workspace-mark.js", picker).href);
await import(new URL("mac-picker.js", picker).href);
await import(new URL("mac-unreachable.js", picker).href);
const { unreachableKey } = (globalThis as unknown as { slircMacUnreachable: { unreachableKey: (key: string, shift: boolean, at: number, count: number) => Record<string, unknown> | null } }).slircMacUnreachable;
const { pickerRows, label } = (globalThis as unknown as { slircMacPicker: { pickerRows: (w: string[], s: string | null) => Array<Record<string, unknown>>; label: (o: string) => string } }).slircMacPicker;

test("the picker's copies of the web dialog's marks are current", async () => {
  for (const [name, make] of Object.entries(assets)) {
    expect(await Bun.file(new URL(name, picker)).text(), `run bun desktop/picker-assets.ts (${name})`).toBe(await make());
  }
  for (const [path, make] of Object.entries(nativeAssets)) {
    expect(await Bun.file(new URL(`../../${path}`, import.meta.url)).text(), `run bun desktop/picker-assets.ts (${path})`).toBe(await make());
  }
});

test("saved workspaces come first in the order opened, then app.slirc.org until it is saved", () => {
  const rows = pickerRows(["https://ai-guild.slirc.app", "https://dev.example.test:8443"], "https://dev.example.test:8443");
  expect(rows.map((row) => [row.origin, row.saved, row.selected])).toEqual([
    ["https://ai-guild.slirc.app", true, false],
    ["https://dev.example.test:8443", true, true],
    ["https://app.slirc.org", false, false],
  ]);
  expect(rows[0]).toMatchObject({ name: "ai-guild", letter: "A", label: "ai-guild.slirc.app", note: "" });
  expect(WORKSPACE_PALETTE).toContain(rows[0]!.color as string);
  expect(rows[2]).toMatchObject({ name: "Slirc", logo: "/icons/slirc.svg", note: "Slirc's own workspace" });
  expect(pickerRows(["https://app.slirc.org"], null).map((row) => row.origin)).toEqual(["https://app.slirc.org"]);
  expect(pickerRows([], null).map((row) => row.saved)).toEqual([false]);
});

test("a saved address with a port shows in full, any other by its host", () => {
  expect(label("https://dev.example.test:8443")).toBe("https://dev.example.test:8443");
  expect(label("https://xmiro.slirc.app")).toBe("xmiro.slirc.app");
});

test("on the unreachable screen Tab cycles the buttons, Enter presses the focused one, Escape switches", () => {
  expect(unreachableKey("Tab", false, 2, 3)).toEqual({ focus: 0 });
  expect(unreachableKey("Tab", false, 0, 3)).toEqual({ focus: 1 });
  expect(unreachableKey("Tab", true, 0, 3)).toEqual({ focus: 2 });
  expect(unreachableKey("Tab", false, -1, 3)).toEqual({ focus: 0 });
  expect(unreachableKey("Enter", false, 1, 3)).toEqual({ press: 1 });
  expect(unreachableKey("Enter", false, -1, 3)).toEqual({ post: "retry" });
  expect(unreachableKey("Escape", false, 2, 3)).toEqual({ post: "switch" });
  expect(unreachableKey("a", false, 2, 3)).toBeNull();
});

test("self-hosted origins work in the Mac picker and ShellWebView restricts in-app navigation to the active workspace origin", async () => {
  const rows = pickerRows(["https://chat.example.com"], "https://chat.example.com");
  expect(rows[0]).toMatchObject({ origin: "https://chat.example.com", name: "chat", letter: "C", label: "chat.example.com", saved: true, selected: true });
  expect(label("https://chat.example.com")).toBe("chat.example.com");

  const swift = await Bun.file(new URL("../../desktop/Slirc/AppDelegate.swift", import.meta.url)).text();
  const isWorkspaceFn = swift.slice(swift.indexOf("private func isWorkspace("), swift.indexOf("private func openOutside("));
  expect(isWorkspaceFn).toContain('url.scheme?.lowercased() == "https"');
  expect(isWorkspaceFn).toContain("url.user == nil");
  expect(isWorkspaceFn).toContain("url.password == nil");
  expect(isWorkspaceFn).toContain("(url.port ?? 443) == (workspace.port ?? 443)");
  expect(swift).toContain("openOutside(action.request.url)");
});

