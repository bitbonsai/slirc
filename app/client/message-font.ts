import { isApplePlatform } from "@client/jump.ts";

type Nav = { platform?: string; userAgent?: string };
export type MessageFont = "sans" | "mono";

const MONO_STACK: readonly { css: string; name: string }[] = [
  { css: '"JetBrains Mono"', name: "JetBrains Mono" },
  { css: "ui-monospace", name: "" },
  { css: '"Cascadia Code"', name: "Cascadia Code" },
  { css: '"SFMono-Regular"', name: "SF Mono" },
  { css: '"Menlo"', name: "Menlo" },
];

export function fontInstalled(css: string, doc: Document | undefined = globalThis.document): boolean {
  const context = doc?.createElement?.("canvas")?.getContext?.("2d");
  if (!context) return false;
  const width = (font: string) => { context.font = `72px ${font}`; return context.measureText("mmmmmmmmmmlli").width; };
  return ["serif", "sans-serif"].some((base) => width(`${css}, ${base}`) !== width(base));
}

export function systemFontName(nav: Nav = globalThis.navigator ?? {}): string {
  if (isApplePlatform(nav)) return "SF Pro";
  if (/Android/.test(nav.userAgent || "")) return "Roboto";
  if (/Win/.test(nav.platform || "") || /Windows/.test(nav.userAgent || "")) return "Segoe UI";
  return "";
}

export function monoFontName(nav: Nav = globalThis.navigator ?? {}, installed: (css: string) => boolean = fontInstalled): string {
  const first = MONO_STACK.find((font) => installed(font.css));
  if (!first) return "";
  return first.css === "ui-monospace" ? (isApplePlatform(nav) ? "SF Mono" : "") : first.name;
}

const cache = new Map<MessageFont, string>();
export function messageFontLabel(kind: MessageFont, nav?: Nav, installed?: (css: string) => boolean): string {
  const cached = !nav && !installed ? cache.get(kind) : undefined;
  if (cached) return cached;
  const name = kind === "mono" ? monoFontName(nav, installed) : systemFontName(nav);
  const label = `${kind === "mono" ? "Monospace" : "System"}${name ? ` (${name})` : ""}`;
  if (!nav && !installed) cache.set(kind, label);
  return label;
}
