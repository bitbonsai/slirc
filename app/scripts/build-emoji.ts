#!/usr/bin/env bun

import dataset from "emojibase-data/en/data.json" with { type: "json" };
import iamcal from "emojibase-data/en/shortcodes/iamcal.json" with { type: "json" };

const SKIP_GROUPS = new Set([2, 9, undefined]);

const rows = [];
const seen = new Set();
const MAX_KEYWORDS = 1;

for (const entry of dataset) {
  if (SKIP_GROUPS.has(entry.group)) continue;
  const codes = iamcal[entry.hexcode];
  if (!codes) continue;
  const shortcodes = Array.isArray(codes) ? codes : [codes];

  const keywords = [...new Set((entry.tags || []).map((s) => s.toLowerCase()))]
    .filter((word) => !shortcodes.includes(word) && word.length <= 10)
    .sort((a, b) => a.length - b.length)
    .slice(0, MAX_KEYWORDS);
  shortcodes.forEach((code, index) => {
    if (seen.has(code)) return;
    seen.add(code);
    rows.push(index === 0 ? [code, entry.emoji, ...keywords] : [code, entry.emoji]);
  });
}

rows.sort((a, b) => a[0].localeCompare(b[0]));

const outUrl = new URL("../public/vendor/emoji.json", import.meta.url);
const json = JSON.stringify(rows);
const bytes = Buffer.byteLength(json, "utf8");
await Bun.write(outUrl, json);
console.log(`wrote ${rows.length} shortcodes (${(bytes / 1024).toFixed(1)} KB raw) to ${outUrl.pathname}`);
