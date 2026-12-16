import { createHash } from "node:crypto";

const PUBLIC_DIR = new URL("../public/", import.meta.url);
const HASH_LEN = 8;

const ASSET_RE = /\.(css|js|png|svg|webmanifest)(\?|$)/;

const TARGETS = ["index.html", "sw.js"];

function assetPaths(html: string, targetTexts: string[]): string[] {
  const fromHtml = [...html.matchAll(/(?:href|src)="(\/[^"]+)"/g)].map((m) => m[1]).filter((u) => ASSET_RE.test(u)).map((u) => u.split("?")[0]);
  const fromVersioned = targetTexts.flatMap((text) => [...text.matchAll(/(\/[^\s"'?]+)\?v=[^"'\s]*/g)].map((m) => m[1]));
  return [...new Set([...fromHtml, ...fromVersioned])];
}

async function hashAsset(path: string): Promise<string | null> {
  const file = Bun.file(new URL(`.${path}`, PUBLIC_DIR));
  if (!(await file.exists())) return null;
  const bytes = await file.arrayBuffer();
  return createHash("sha256").update(Buffer.from(bytes)).digest("hex").slice(0, HASH_LEN);
}

export function rewriteVersions(text: string, hashByPath: Map<string, string>): string {
  let out = text;
  for (const [path, hash] of hashByPath) {
    const escaped = path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    out = out.replace(new RegExp(`${escaped}\\?v=[^"'\\s]*`, "g"), `${path}?v=${hash}`);
  }
  return out;
}

export function cacheHashOf(hashByPath: Map<string, string>): string {
  const digest = createHash("sha256");
  for (const path of [...hashByPath.keys()].sort()) digest.update(`${path}:${hashByPath.get(path)}`);
  return digest.digest("hex").slice(0, HASH_LEN);
}

async function main() {
  const before = new Map<string, string>();
  for (const name of TARGETS) before.set(name, await Bun.file(new URL(name, PUBLIC_DIR)).text());

  const paths = assetPaths(before.get("index.html")!, [...before.values()]);
  const hashByPath = new Map<string, string>();
  for (const path of paths) {
    const hash = await hashAsset(path);
    if (hash) hashByPath.set(path, hash);
  }

  for (const name of TARGETS) {
    const text = before.get(name)!;
    let after = rewriteVersions(text, hashByPath);
    if (name === "sw.js") {
      const cacheHash = cacheHashOf(hashByPath);
      after = after.replace(/const CACHE = "shell-v[^"]*";/, `const CACHE = "shell-v${cacheHash}";`);
    }
    if (after !== text) await Bun.write(new URL(name, PUBLIC_DIR), after);
  }

  console.log(`version-assets: hashed ${hashByPath.size} assets, CACHE shell-v${cacheHashOf(hashByPath)}`);
}

if (import.meta.main) await main();
