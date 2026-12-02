import { expect, test } from "bun:test";
import { fontInstalled, messageFontLabel, monoFontName, systemFontName } from "@client/message-font.ts";

const mac = { platform: "MacIntel", userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)" };
const windows = { platform: "Win32", userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" };
const android = { platform: "Linux armv81", userAgent: "Mozilla/5.0 (Linux; Android 15; Pixel 9)" };
const linux = { platform: "Linux x86_64", userAgent: "Mozilla/5.0 (X11; Linux x86_64)" };
const has = (...fonts: string[]) => (css: string) => fonts.includes(css);

test("the system font is named per platform, and left unnamed where it cannot be known", () => {
  expect(systemFontName(mac)).toBe("SF Pro");
  expect(systemFontName({ platform: "iPhone" })).toBe("SF Pro");
  expect(systemFontName(windows)).toBe("Segoe UI");
  expect(systemFontName(android)).toBe("Roboto");
  expect(systemFontName(linux)).toBe("");
  expect(messageFontLabel("sans", mac, has())).toBe("System (SF Pro)");
  expect(messageFontLabel("sans", linux, has())).toBe("System");
});

test("the monospace name is the first font of the stack that is installed", () => {
  expect(messageFontLabel("mono", mac, has('"JetBrains Mono"', '"Menlo"'))).toBe("Monospace (JetBrains Mono)");
  expect(monoFontName(mac, has("ui-monospace", '"Menlo"'))).toBe("SF Mono");
  expect(monoFontName(mac, has('"SFMono-Regular"', '"Menlo"'))).toBe("SF Mono");
  expect(monoFontName(mac, has('"Menlo"'))).toBe("Menlo");
  expect(monoFontName(windows, has('"Cascadia Code"'))).toBe("Cascadia Code");
  // ui-monospace outside Apple, or nothing from the stack: the browser picks, so no name is claimed.
  expect(messageFontLabel("mono", linux, has("ui-monospace", '"Cascadia Code"'))).toBe("Monospace");
  expect(messageFontLabel("mono", linux, has())).toBe("Monospace");
});

test("a font counts as installed only when it measures differently from a fallback", () => {
  const widths: Record<string, number> = { serif: 500, "sans-serif": 540 };
  const doc = (installed: string[]) => ({ createElement: () => ({ getContext: () => {
    const context = { font: "", measureText: () => {
      const stack = context.font.replace(/^72px /, "").split(", ");
      return { width: installed.includes(stack[0]!) ? 561 : widths[stack[stack.length - 1]!]! };
    } };
    return context;
  } }) }) as unknown as Document;
  expect(fontInstalled('"JetBrains Mono"', doc(['"JetBrains Mono"']))).toBe(true);
  expect(fontInstalled('"JetBrains Mono"', doc([]))).toBe(false);
  expect(fontInstalled('"Menlo"', undefined)).toBe(false);
});
