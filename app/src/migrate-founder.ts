export {};
process.env.SLIRC_IRC_MIGRATION = "1";
const { ircKey } = await import("./irc-key.ts");
const { dropStoredIrcPasswords, hasStoredIrcPasswordColumns } = await import("./db.ts");
const { migrateIrcPasswords } = await import("./irc-migration.ts");

ircKey();

if (hasStoredIrcPasswordColumns()) {
  await migrateIrcPasswords();
  const left = dropStoredIrcPasswords();
  if (left) throw new Error(`${left} rows still hold a stored IRC password after the migration; see the errors above`);
}

const { ensureOperIrcAccount, ensureOwnerIrcAccount } = await import("./accounts.ts");
const { ergoOperUser } = await import("./config.ts");
const { operClient } = await import("./grants.ts");
await ensureOwnerIrcAccount();
await ensureOperIrcAccount();
const client = await operClient();
console.log(`connected as IRC oper ${ergoOperUser()}`);
client.quit();
