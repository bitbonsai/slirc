// What a group export zip asks an import to do, read and checked before anything is touched.
// The zip is untrusted input: its format and version must be known, every file in it must be one
// the export format names, and every channel, thread and upload name is validated here before it
// is used as a channel name, a database key or a path. The layout is in group-export.ts (FORMAT).
// This file opens no database, so the history step can run without the app's environment.

import { ZipReader, type ZipEntry } from "./zip-reader.ts";

export const IMPORT_FORMAT = "slirc-group-export";
export const IMPORT_VERSION = 1;
export const MAX_MANIFEST_BYTES = 8 * 1024 * 1024;
export const MAX_JSONL_BYTES = 0xffff_fffe;
export const MAX_UPLOAD_BYTES = 64 * 1024 * 1024;

const SLUG = /^[a-z][a-z0-9-]{0,14}[a-z0-9]$/;
const CHANNEL = /^#[a-z][a-z0-9_-]{1,31}$/;
const RESERVED = /^#(?:t|dm|g)-/;
const THREAD = /^#t-[a-z0-9_-]{1,29}$/;
export const MSGID = /^[A-Za-z0-9_-]{1,64}$/;
export const UPLOAD_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const CONTROL = /[\x00-\x1f\x7f]/g;

export type PlanChannel = { source: string; target: string; name: string; heading: string; link: string; topic: string; file: ZipEntry };
export type PlanThread = { channel: string; parent: string; root: string; title: string; rootNick: string; rootText: string; rootTime: string; createdAt: number; file: ZipEntry };
export type ImportPlan = {
  group: { slug: string; name: string; description: string; repo: string; website: string };
  keepNames: boolean;
  channels: PlanChannel[];
  threads: PlanThread[];
  // Where a channel of the export lands on this instance, or null when it is not part of it.
  target(channel: string): string | null;
};

const fail = (message: string): never => { throw new Error(message); };
const text = (value: unknown, max: number): string => (typeof value === "string" ? value.replace(CONTROL, " ").trim().slice(0, max) : "");
const link = (value: unknown): string => {
  const url = text(value, 200);
  try { return url && new URL(url).protocol === "https:" && !/\s/.test(url) ? url : ""; } catch { return ""; }
};

export async function readPlan(zip: ZipReader, options: { keepNames?: boolean } = {}): Promise<ImportPlan> {
  const manifestEntry = zip.entry("manifest.json") ?? fail("This zip has no manifest.json, so it is not a project export.");
  let manifest: any;
  try { manifest = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(await zip.bytes(manifestEntry, MAX_MANIFEST_BYTES))); } catch { fail("manifest.json is not readable."); }
  if (manifest?.format !== IMPORT_FORMAT) fail("This zip is not a Slirc project export.");
  if (manifest.version !== IMPORT_VERSION) fail(`This export is format version ${JSON.stringify(manifest.version)}. This Slirc reads version ${IMPORT_VERSION}. Update Slirc and try again.`);

  const slug = typeof manifest.group?.slug === "string" && SLUG.test(manifest.group.slug) ? manifest.group.slug as string : fail("The export's project name is not valid.");
  const keepNames = options.keepNames === true;
  const used = new Set<string>(["manifest.json"]);
  const take = (name: unknown): ZipEntry => {
    const entry = typeof name === "string" ? zip.entry(name) : undefined;
    if (!entry) return fail(`The export lists ${JSON.stringify(name)}, which is not in the zip.`);
    used.add(entry.name);
    return entry;
  };

  if (!Array.isArray(manifest.channels) || !Array.isArray(manifest.threads)) fail("manifest.json lists no channels.");
  const channels: PlanChannel[] = [];
  for (const item of manifest.channels) {
    const source = typeof item?.channel === "string" ? item.channel : "";
    const name = source.slice(slug.length + 2);
    if (!CHANNEL.test(source) || !source.startsWith(`#${slug}-`) || !name || item.name !== name) fail(`Channel ${JSON.stringify(item?.channel)} is not a valid channel of this project.`);
    if (item.file !== `channels/${source.slice(1)}.jsonl`) fail(`Channel ${source} points at an unexpected file.`);
    const target = keepNames ? source : `#${name}`;
    if (!CHANNEL.test(target) || RESERVED.test(target)) fail(`${source} cannot become ${target} here. Import with --keep-names.`);
    if (channels.some((other) => other.source === source || other.target === target)) fail(`Channel ${source} is listed twice.`);
    channels.push({ source, target, name, heading: text(item.heading, 140), link: link(item.link), topic: text(item.topic, 390), file: take(item.file) });
  }
  const targets = new Map(channels.map((channel) => [channel.source, channel.target]));

  const threads: PlanThread[] = [];
  for (const item of manifest.threads) {
    const channel = typeof item?.channel === "string" ? item.channel : "";
    if (!THREAD.test(channel) || threads.some((other) => other.channel === channel) || targets.has(channel)) fail(`Thread ${JSON.stringify(item?.channel)} is not a valid thread channel.`);
    const parent = targets.get(item.parent) ?? fail(`Thread ${channel} hangs from a channel that is not in the export.`);
    if (typeof item.root !== "string" || !MSGID.test(item.root)) fail(`Thread ${channel} has no valid root message.`);
    if (item.file !== `threads/${channel.slice(1)}.jsonl`) fail(`Thread ${channel} points at an unexpected file.`);
    threads.push({
      channel, parent, root: item.root, title: text(item.title, 200), rootNick: text(item.rootNick, 64), rootText: text(item.rootText, 2_000),
      rootTime: text(item.rootTime, 40), createdAt: Number.isSafeInteger(item.createdAt) && item.createdAt > 0 ? item.createdAt : Date.now(), file: take(item.file),
    });
  }
  for (const thread of threads) targets.set(thread.channel, thread.channel);

  // Nothing unexpected may ride along: every other file must be one the format names.
  for (const entry of zip.entries) {
    if (used.has(entry.name)) continue;
    const upload = /^uploads\/([^/]+)$/.exec(entry.name)?.[1];
    const known = entry.name === "uploads/index.jsonl" || entry.name === "reply-threads/roots.jsonl" || entry.name === "reply-threads/messages.jsonl" || (!!upload && UPLOAD_ID.test(upload));
    if (!known) fail(`The zip holds a file the export format does not name: ${JSON.stringify(entry.name.slice(0, 80))}.`);
  }

  return {
    group: { slug, name: text(manifest.group.name, 40) || slug, // Older exports kept a second text, readmeIntro; it stands in when there is no description.
      description: text(manifest.group.description, 200) || text(manifest.group.readmeIntro, 200), website: link(manifest.group.website), repo: /^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/.test(manifest.group.repo ?? "") ? manifest.group.repo : "" },
    keepNames, channels, threads,
    target: (channel) => targets.get(channel) ?? null,
  };
}
