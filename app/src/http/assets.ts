import { createHash } from "node:crypto";
import { devLinks } from "./session.ts";
import { brandKind } from "../config.ts";

let clientBuild: Promise<{ version: string; body: string } | null> | undefined;

let videoEncodeBuild: Promise<{ version: string; body: string } | null> | undefined;

export function clientVersion(bundle: string): string {
  return createHash("sha256").update(bundle).digest("hex").slice(0, 8);
}

function runClientBuild(entry = "./client/main.ts", minify = false) {
  return Bun.build({ entrypoints: [entry], target: "browser", minify })
    .then(async (build) => {
      if (!build.success || !build.outputs[0]) { console.error("client build failed", build.logs); return null; }
      const body = await build.outputs[0].text();
      return { version: clientVersion(body), body };
    })
    .catch(() => null);
}

export function buildClient() {
  return devLinks ? runClientBuild() : (clientBuild ??= runClientBuild("./client/main.ts", true));
}

export const buildVideoEncode = () => (devLinks ? runClientBuild("./client/video-encode.ts", true) : (videoEncodeBuild ??= runClientBuild("./client/video-encode.ts", true)));

const assetHashes = new Map<string, string>();

export async function assetVersion(path: string): Promise<string> {
  if (path === "/client.js") return (await buildClient())?.version || "";
  if (path === "/video-encode.js") return (await buildVideoEncode())?.version || "";

  const known = devLinks ? undefined : assetHashes.get(path);
  if (known !== undefined) return known;
  if (!/^\/[A-Za-z0-9_./-]+$/.test(path) || path.includes("..")) return "";
  const file = Bun.file(`./public${path}`);
  const hash = (await file.exists()) ? createHash("sha256").update(new Uint8Array(await file.arrayBuffer())).digest("hex").slice(0, 8) : "";
  assetHashes.set(path, hash);
  return hash;
}

const SHELL_ASSET = /\b(href|src)="(\/[A-Za-z0-9_./-]+\.(?:js|css|webmanifest|svg))(?:\?v=[^"#]*)?(#[^"]*)?"/g;

const shellCache = new Map<string, string>();

export async function versionShell(html: string): Promise<string> {
  const brand = brandKind();
  const cacheKey = `${brand}\0${html}`;
  if (!devLinks) {
    const cached = shellCache.get(cacheKey);
    if (cached !== undefined) return cached;
  }
  const paths = [...new Set([...html.matchAll(SHELL_ASSET)].map((match) => match[2]!))];
  const versions = new Map<string, string>();
  await Promise.all(paths.map(async (path) => { versions.set(path, await assetVersion(path)); }));
  const versioned = html.replace(SHELL_ASSET, (whole, attribute: string, path: string, fragment = "") => {
    const version = versions.get(path);
    return version ? `${attribute}="${path}?v=${version}${fragment}"` : whole;
  });
  const [sprite, video] = await Promise.all([assetVersion("/icons/lucide/sprite.svg"), assetVersion("/video-encode.js")]);
  const branded = versioned.replace(/<html\b/, `<html data-brand="${brand}"`);
  const metas = (sprite ? `<meta name="slirc-sprite" content="${sprite}" />` : "") + (video ? `<meta name="slirc-video" content="${video}" />` : "");
  const out = metas ? branded.replace("</head>", `${metas}</head>`) : branded;
  if (!devLinks) {
    if (shellCache.size >= 32) shellCache.clear();
    shellCache.set(cacheKey, out);
  }
  return out;
}

const LONG_CACHE = "public, max-age=31536000, immutable";

export async function assetCacheControl(path: string, version: string | undefined): Promise<string> {
  if (devLinks || !version) return "no-cache";
  return version === (await assetVersion(path)) ? LONG_CACHE : "no-cache";
}
