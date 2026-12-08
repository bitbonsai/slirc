import "./server.ts";
import { startSlircBot } from "./slirc-bot.ts";
import { ensureHelperAccounts, retireAmbientAccounts, startHelpers } from "./helper-bot.ts";
import { brandKind, configuredOwnerNick, enabledHelpers, ergoOperUser } from "./config.ts";
import { configuredAppOrigin } from "./request-security.ts";
import { backfillAdminOps } from "./admin-ops.ts";

configuredOwnerNick();
configuredAppOrigin();
brandKind();
ergoOperUser();
// A typo in SLIRC_HELPERS stops the boot here instead of quietly dropping a helper.
const helpers = enabledHelpers();

// PUSHBOT_ENABLED is the pre-rename name; keep honouring it for local scripts.
const disabled = process.env.SLIRC_BOT_ENABLED === "false" || process.env.PUSHBOT_ENABLED === "false";
if (!disabled) startSlircBot();

// Room helpers answer only in rooms someone invited them to.
if (helpers.length) {
  // A helper without an account stays offline; never let that stop the app from starting.
  await ensureHelperAccounts().catch((error) => console.error("helper accounts:", error));
  startHelpers();
}

// The scripted ambient accounts are gone; an instance that still has them drops them here.
await retireAmbientAccounts().catch((error) => console.error("ambient accounts:", error));

// Admins are channel operators in every channel and thread (DMs and groups aside). Channels made
// before this, or whose grant failed, catch up here; a repeat run changes nothing. Runs in the
// background so a slow or unreachable Ergo never holds up the boot.
void backfillAdminOps()
  .then(({ channels, failed, firstError }) => { if (failed) console.error(`admin ops backfill: ${failed} of ${channels} channels failed, first ${firstError}`); })
  .catch((error) => console.error("admin ops backfill:", error instanceof Error ? error.message : error));
