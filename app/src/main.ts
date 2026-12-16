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

const helpers = enabledHelpers();

const disabled = process.env.SLIRC_BOT_ENABLED === "false" || process.env.PUSHBOT_ENABLED === "false";
if (!disabled) startSlircBot();

if (helpers.length) {

  await ensureHelperAccounts().catch((error) => console.error("helper accounts:", error));
  startHelpers();
}

await retireAmbientAccounts().catch((error) => console.error("ambient accounts:", error));

void backfillAdminOps()
  .then(({ channels, failed, firstError }) => { if (failed) console.error(`admin ops backfill: ${failed} of ${channels} channels failed, first ${firstError}`); })
  .catch((error) => console.error("admin ops backfill:", error instanceof Error ? error.message : error));
