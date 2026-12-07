// Post a short note to the open channel (or a named channel) about what a release changed for users.
//
//   bun scripts/update-note.ts last                                    print the last commit a note covered
//   bun scripts/update-note.ts facts                                   print what this instance offers
//   echo "We fixed ..." | bun scripts/update-note.ts say [--channel #c] [--dry-run]
//   bun scripts/update-note.ts record --to <sha>                       mark <sha> as covered, posting nothing
//
// `say` posts the text on stdin as the `updates` bot as written and records nothing. Several lines
// go as one message. --dry-run prints the note and changes nothing.
//
// Runs in the app container, where the database and Ergo settings already are.

import { openRoom } from "../src/welcome.ts";
import { handNote, instanceFacts, lastCommit, postNote, recordCommit } from "../src/update-notes.ts";

const args = process.argv.slice(2);
const command = args[0];
const dryRun = args.includes("--dry-run");
const to = args.includes("--to") ? args[args.indexOf("--to") + 1] || "" : "";
const channelArg = args.includes("--channel") ? (args[args.indexOf("--channel") + 1] || "").trim().toLowerCase() : "";
if (channelArg && !/^#[a-z0-9][a-z0-9_-]{0,62}$/i.test(channelArg)) {
  console.error(`invalid channel: ${channelArg}`);
  process.exit(2);
}

if (command === "last") {
  console.log(lastCommit() || "");
} else if (command === "facts") {
  console.log(instanceFacts());
} else if (command === "record" && /^[0-9a-f]{7,40}$/.test(to)) {
  recordCommit(to);
  console.log(`recorded ${to.slice(0, 8)} as covered`);
} else if (command === "say") {
  const target = channelArg || openRoom();
  const note = handNote(await new Response(Bun.stdin.stream()).text());
  if (!dryRun) await postNote(target, note);
  console.log(dryRun ? note : `posted to ${target}:\n${note}`);
} else {
  console.error("usage: bun scripts/update-note.ts last | facts | say [--channel <#channel>] [--dry-run] < note | record --to <sha>");
  process.exit(2);
}
