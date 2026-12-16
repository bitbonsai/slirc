process.env.DB_PATH = ":memory:";

{
  const { mkdtempSync } = require("node:fs") as typeof import("node:fs");
  const root = mkdtempSync(`${require("node:os").tmpdir()}/slirc-app-test-state-`);
  process.env.XDG_STATE_HOME = `${root}/state`;
  process.env.PI_CODING_AGENT_DIR = `${root}/pi`;
}
process.env.NODE_ENV = "test";
process.env.APP_ORIGIN = "https://app.example.test";
delete process.env.APP_HOST;
delete process.env.SLIRC_BRAND;
delete process.env.APPLE_APP_IDS;
delete process.env.WAITLIST_API_URL;
delete process.env.WAITLIST_ORIGIN;
delete process.env.VAPID_CONTACT;
process.env.OWNER_NICK = "bitbonsai";
process.env.ADMIN_NICK = "bitbonsai";
process.env.USERS_JSON = JSON.stringify({ bitbonsai: "owner@example.com" });
process.env.OPEN_CHANNELS = "#help, #support";

process.env.SLIRC_MODE = "public_playground";
process.env.ERGO_API_MOCK = "true";
process.env.ERGO_OPER_USER = "slirc-org";

delete process.env.DEV_IRC_NICK;
delete process.env.BOT_LIMIT;

delete process.env.SLIRC_CLIENT;
delete process.env.SLIRC_CLIENT_V2;

for (const key of ["RESEND_API_KEY", "OPENROUTER_API_KEY", "TYPESAFE_API_KEY", "GIPHY_API_KEY", "ERGO_API_TOKEN", "ERGO_API_TOKEN_FILE"]) delete process.env[key];

export {};
