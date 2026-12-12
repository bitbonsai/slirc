import { afterEach, beforeEach, expect, test } from "bun:test";
import { peekSavedDraft, savePeekDraft, takePeekDraft } from "@client/peek.ts";

process.env.DB_PATH ||= `/tmp/slirc-peek-oauth-${process.pid}.sqlite`;
process.env.ERGO_OPER_USER ||= "oper";
const { oauth, oauthProviders } = await import("../src/routes/oauth.ts");

const storage = new Map<string, string>();
const prevStorage = globalThis.localStorage;

beforeEach(() => {
  storage.clear();
  (globalThis as unknown as { localStorage: Storage }).localStorage = {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => { storage.set(k, v); },
    removeItem: (k: string) => { storage.delete(k); },
    clear: () => storage.clear(),
    key: (i: number) => [...storage.keys()][i] ?? null,
    get length() { return storage.size; },
  };
});

afterEach(() => {
  (globalThis as unknown as { localStorage: Storage }).localStorage = prevStorage;
  delete process.env.SLIRC_GITHUB_OAUTH_CLIENT_ID;
  delete process.env.SLIRC_GITHUB_OAUTH_CLIENT_SECRET;
  delete process.env.SLIRC_GOOGLE_OAUTH_CLIENT_ID;
  delete process.env.SLIRC_GOOGLE_OAUTH_CLIENT_SECRET;
});

test("savePeekDraft, peekSavedDraft, and takePeekDraft preserve a draft for its channel and expire after an hour", () => {
  savePeekDraft("#myarc-feedback", "  Found a bug in Dia import  ", 1000);
  expect(peekSavedDraft(2000)).toEqual({ channel: "#myarc-feedback", text: "Found a bug in Dia import" });
  expect(takePeekDraft("#other", 2000)).toBe("");
  expect(takePeekDraft("#MYARC-FEEDBACK", 2000)).toBe("Found a bug in Dia import");
  expect(peekSavedDraft(2000)).toBeNull();
  expect(takePeekDraft("#myarc-feedback", 2000)).toBe("");

  savePeekDraft("#myarc-feedback", "Stale draft", 1000);
  expect(peekSavedDraft(1000 + 61 * 60_000)).toBeNull();
  expect(takePeekDraft("#myarc-feedback", 1000 + 61 * 60_000)).toBe("");
});

test("oauthProviders reflects configured env vars and /auth/oauth redirects with a state cookie", async () => {
  expect(oauthProviders()).toEqual({ github: false, google: false });

  process.env.SLIRC_GITHUB_OAUTH_CLIENT_ID = "gh-id";
  process.env.SLIRC_GITHUB_OAUTH_CLIENT_SECRET = "gh-secret";
  expect(oauthProviders()).toEqual({ github: true, google: false });

  const res = await oauth.request("https://chat.example.com/auth/oauth/github?next=%2F%23myarc-feedback");
  expect(res.status).toBe(302);
  const location = res.headers.get("location") || "";
  expect(location).toStartWith("https://github.com/login/oauth/authorize?");
  expect(location).toContain("client_id=gh-id");
  const cookie = res.headers.get("set-cookie") || "";
  expect(cookie).toContain("slirc_oauth_state=");
  expect(decodeURIComponent(cookie)).toContain(`"next":"/#myarc-feedback"`);

  const bad = await oauth.request("https://chat.example.com/auth/oauth/unknown");
  expect(bad.status).toBe(404);
});
