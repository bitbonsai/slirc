import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import opencode, { pluginFolder } from "./module.ts";
import { unsupported } from "./shared.ts";
import { fakeOpencode } from "../../../test/support/fake-opencode.ts";

// A stand-in `opencode` on a fake PATH and config home.
const made: ReturnType<typeof fakeOpencode>[] = [];
function fake(version = "2.3.2") {
  const one = fakeOpencode(version);
  made.push(one);
  return { ...one, folder: pluginFolder(one.env) };
}
afterEach(() => { for (const one of made.splice(0)) one.done(); });

const apply = (steps: { apply(): void }[]) => steps.forEach((step) => step.apply());

test("detect reads the version and knows when it runs in OpenCode's shell", () => {
  const { env } = fake();
  expect(opencode.detect(env)).toEqual({ installed: true, inside: false, version: "2.3.2" });
  expect(opencode.detect({ ...env, OPENCODE: "1" }).inside).toBe(true);
});

test("install copies the plugin folder and reloads OpenCode once, and a second install does nothing", () => {
  const { env, folder, calls } = fake();
  expect(opencode.status(env, "3.1.2")).toEqual({ state: "missing" });
  const steps = opencode.install(env, "3.1.2");
  expect(steps.map((step) => step.doing)).toEqual([`copy the Slirc plugin to ${folder}`, "reload OpenCode so it loads the plugin"]);
  apply(steps);
  expect(calls().filter((call) => call === "reload")).toHaveLength(1);
  expect(readFileSync(join(folder, "tui.js"), "utf8")).toContain("export default");
  expect(opencode.status(env, "3.1.2")).toEqual({ state: "current", version: "3.1.2" });
  expect(opencode.install(env, "3.1.2")).toEqual([]);
  expect(calls().filter((call) => call === "reload")).toHaveLength(1);
});

test("a failed reload says what to do next", () => {
  const { env, failReload } = fake();
  failReload();
  expect(() => apply(opencode.install(env, "3.1.2"))).toThrow("Quit OpenCode and start it again");
});

test("an older plugin is replaced whole, dropping files the new one doesn't have", () => {
  const { env, folder } = fake();
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "package.json"), JSON.stringify({ name: "slirc-agent-opencode", version: "3.0.0" }));
  writeFileSync(join(folder, "old.js"), "");
  expect(opencode.status(env, "3.1.2")).toEqual({ state: "outdated", version: "3.0.0" });
  apply(opencode.install(env, "3.1.2"));
  expect(existsSync(join(folder, "old.js"))).toBe(false);
  expect(opencode.status(env, "3.1.2").state).toBe("current");
});

test("uninstall removes only our folder", () => {
  const { env, folder } = fake();
  const other = join(folder, "..", "someone-else");
  mkdirSync(other, { recursive: true });
  apply(opencode.install(env, "3.1.2"));
  expect(opencode.uninstall(env).map((step) => step.doing)).toEqual([`delete ${folder}`]);
  apply(opencode.uninstall(env));
  expect(existsSync(folder)).toBe(false);
  expect(existsSync(other)).toBe(true);
  expect(opencode.uninstall(env)).toEqual([]);
});

test("someone else's slirc plugin folder is a conflict, never overwritten", () => {
  const { env, folder } = fake();
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "index.js"), "mine");
  const status = opencode.status(env, "3.1.2");
  expect(status.state).toBe("conflict");
  expect(status.detail).toContain("Move it out of");
  expect(opencode.install(env, "3.1.2")).toEqual([]);
  expect(opencode.uninstall(env)).toEqual([]);
  expect(readFileSync(join(folder, "index.js"), "utf8")).toBe("mine");
});

test("the plugin folder slirc-agent 2.x wrote is replaced, not a conflict", () => {
  const { env, folder } = fake();
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "index.js"), 'const registry = globalThis[Symbol.for("slirc-agent.opencode.v2")];');
  writeFileSync(join(folder, "tui.js"), "");
  expect(opencode.status(env, "3.1.2")).toEqual({ state: "outdated", version: "2.x" });
  apply(opencode.install(env, "3.1.2"));
  expect(opencode.status(env, "3.1.2").state).toBe("current");
});

test("the session key is the OpenCode session the shell runs in", () => {
  const { env } = fake();
  expect(opencode.sessionKey!({ ...env, OPENCODE: "1", OPENCODE_SESSION_ID: "ses_abc" })).toBe("ses_abc");
  expect(opencode.sessionKey!({ ...env, OPENCODE_SESSION_ID: "ses_abc" })).toBeUndefined();
});

test("OpenCode 1.x and untested 2.x releases are refused with what to do", () => {
  for (const [version, says] of [["1.19.6", "Install OpenCode 2"], ["2.2.7", "opencode upgrade"], ["2.4.0", "npx slirc-agent@latest"]]) {
    const { env, folder } = fake(version);
    const status = opencode.status(env, "3.1.2");
    expect(status.state).toBe("conflict");
    expect(status.detail).toContain(says);
    expect(opencode.install(env, "3.1.2")).toEqual([]);
    expect(existsSync(folder)).toBe(false);
  }
  expect(unsupported("2.3.0")).toBeUndefined();
  expect(unsupported("2.3.9")).toBeUndefined();
  expect(unsupported(undefined)).toBeUndefined();
});

test("a missing bundle fails with what to do next", () => {
  const { env, source } = fake();
  rmSync(join(source, "package.json"));
  expect(() => apply(opencode.install(env, "3.1.2"))).toThrow("Reinstall slirc-agent");
});

test("launch starts the TUI with pairing armed and passes extra arguments", () => {
  const { env, calls } = fake();
  const launch = opencode.launch("calango.slirc.app", env, ["-c"]);
  expect(launch).toMatchObject({ bin: "opencode", args: ["-c"] });
  expect(launch.env.SLIRC_CONNECT).toBe("calango.slirc.app");
  expect(calls()).toEqual([]);
});
