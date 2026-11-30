import { expect, test } from "bun:test";
import { llmsContent, mdAssets, redirectPages, renderAll } from "../scripts/build-docs.ts";

const HOME = "index.html";
const PATHS = [HOME, "getting-started/index.html", "download/index.html", "channels/index.html", "messages/index.html", "threads/index.html", "notifications/index.html", "privacy/index.html", "terms/index.html", "clients/index.html", "agents/index.html", "bots/index.html", "setup/index.html", "about/index.html", "comparison/index.html", "faq/index.html", "design/index.html"];

test("docs render every page with one active nav item", () => {
  const pages = renderAll();
  for (const path of PATHS) expect(pages[path], path).toBeDefined();
  for (const html of Object.values(pages)) {
    expect(html).toContain('<main id="main">');
    expect(html).toContain('id="docs-nav"');
    const navigation = html.match(/<nav[^>]*id="docs-nav"[\s\S]*?<\/nav>/)?.[0] || "";
    expect(navigation.match(/aria-current="page"/g)?.length ?? 0).toBe(1);
  }
});


test("docs links resolve to generated pages", () => {
  const pages = renderAll();
  const resolve = (href: string) => (href === "/docs" ? HOME : `${href.replace(/^\/docs\//, "")}/index.html`);
  for (const [path, html] of Object.entries(pages)) {
    for (const match of html.matchAll(/href="(\/docs[^"#]*)/g)) {
      const href = match[1];
      if (/\./.test(href)) continue;
      expect(pages[resolve(href)], `${path} -> ${href}`).toBeDefined();
    }
  }
});

test("/docs/install forwards to /docs/download", () => {
  expect(renderAll({})["install/index.html"]).toBeUndefined();
  expect(redirectPages()["install/index.html"]).toContain('url=/docs/download"');
});

test("docs stay neutral by default and honor DOCS_APP_ORIGIN and DOCS_ORIGIN", () => {
  const neutral = renderAll({});
  expect(neutral["clients/index.html"]).toContain("chat.example.com");
  expect(neutral["clients/index.html"]).not.toContain("{{host}}");
  expect(neutral["clients/index.html"]).not.toContain("app.slirc.org");
  expect(neutral["bots/index.html"]).toContain("chat.example.com");
  expect(neutral["bots/index.html"]).not.toContain("{{host}}");
  expect(neutral["bots/index.html"]).not.toContain("app.slirc.org");
  expect(neutral["setup/index.html"]).not.toContain("slirc.app/#pricing");
  expect(neutral["getting-started/index.html"]).not.toContain("Mauricio");
  expect(neutral["getting-started/index.html"]).not.toContain("@bitbonsai");

  const defaultLlms = llmsContent({});
  expect(defaultLlms).toContain("served under /docs/.");
  expect(defaultLlms).toContain("(/docs/clients.md)");
  expect(defaultLlms).not.toContain("app.slirc.org");
  expect(defaultLlms).not.toContain("docs.slirc.org");

  const hostedEnv = { DOCS_APP_ORIGIN: "https://chat.example.test", DOCS_ORIGIN: "https://docs.example.test" };
  const hosted = renderAll(hostedEnv);
  expect(hosted["clients/index.html"]).toContain("server = &quot;chat.example.test&quot;");
  expect(hosted["bots/index.html"]).toContain("<code>chat.example.test</code>");
  expect(hosted["index.html"]).toContain('href="https://chat.example.test/open-chat">#open-chat</a>');

  const hostedLlms = llmsContent(hostedEnv);
  expect(hostedLlms).toContain("Web app at https://chat.example.test, IRC clients on chat.example.test:6697");
  expect(hostedLlms).toContain("served under https://docs.example.test/docs/.");
  expect(hostedLlms).toContain("(https://docs.example.test/docs/clients.md)");
});

test("markdown copies include every source page", () => {
  const assets = mdAssets();
  expect(Object.keys(assets).sort()).toEqual(Object.values(assets).map((path) => path.split("/").at(-1)!).sort());
});

test("built docs are not stale: public copies match app/docs sources", () => {
  const { readFileSync } = require("node:fs");
  const { join } = require("node:path");
  for (const [dest, source] of Object.entries(mdAssets())) {
    expect(readFileSync(join(import.meta.dir, "..", "public", "docs", dest), "utf8")).toBe(readFileSync(source as string, "utf8"));
  }
});
