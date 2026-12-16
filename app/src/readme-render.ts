const ALLOWED_TAGS = new Set(["h3", "h4", "h5", "h6", "p", "blockquote", "pre", "code", "ul", "ol", "li", "hr", "table", "thead", "tbody", "tr", "th", "td", "strong", "em", "del", "a"]);
const LINK_ATTRIBUTES = 'target="_blank" rel="noopener noreferrer nofollow ugc"';

const IMAGE = String.fromCharCode(3), BLOCK = String.fromCharCode(4);
const PREVIEW_LINES = 6;

export type RenderedReadme = { html: string; preview: string; more: boolean };

const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (char) => (char === "&" ? "&amp;" : char === "<" ? "&lt;" : char === ">" ? "&gt;" : char === '"' ? "&quot;" : "&#39;"));

export function readmeHref(raw: string, repo: string): string {
  const value = raw.trim();
  if (!value || /[\x00-\x20]/.test(value)) return "";
  const home = `https://github.com/${repo}`;
  try {

    if (/^[a-z][a-z0-9+.-]*:/i.test(value)) {
      const url = new URL(value);
      return url.protocol === "https:" && !url.username && !url.password ? url.href : "";
    }
    if (value.startsWith("//") || value.startsWith("/")) return "";
    if (value.startsWith("#")) return `${home}${value}`;
    const url = new URL(value, `${home}/blob/HEAD/`);

    return url.origin === "https://github.com" && url.pathname.startsWith(`/${repo}/`) ? url.href : "";
  } catch {
    return "";
  }
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", "#39": "'" };
const decodeEntities = (text: string) => text.replace(/&(#39|[a-z]+);/gi, (whole, name: string) => (Object.hasOwn(ENTITIES, name.toLowerCase()) ? ENTITIES[name.toLowerCase()]! : whole));

export function htmlHref(raw: string): string {
  const value = decodeEntities(raw.trim());
  if (!/^https?:\/\//i.test(value) || /[\x00-\x20<>"'`]/.test(value)) return "";
  try {
    const url = new URL(value);
    return (url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password ? url.href : "";
  } catch {
    return "";
  }
}

function anchorsAsLinks(text: string, kept: Set<string>): string {
  return text.replace(/<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi, (whole, attributes: string, inside: string) => {
    const quoted = /(?:^|\s)href\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i.exec(attributes);
    const href = htmlHref(quoted?.[1] ?? quoted?.[2] ?? quoted?.[3] ?? "");
    if (!href) return whole;

    const words = inside.replace(/<[^>]*>/g, "").replace(/[[\]\\]/g, "\\$&").replace(/\s+/g, " ").trim();
    if (!words) return "";
    const target = href.replace(/[()]/g, (char) => (char === "(" ? "%28" : "%29"));
    kept.add(target);
    return `[${words}](${target})`;
  });
}

export function withoutHtml(markdown: string, kept: Set<string> = new Set()): string {
  const strip = (text: string) => text
    .replace(/<!--[\s\S]*?(?:-->|$)/g, "")
    .replace(/<(script|style|iframe|object|embed|noscript|template|svg|math)\b[\s\S]*?(?:<\/\1\s*>|$)/gi, "")

    .replace(/<(https:\/\/[^\s<>]+)>/g, "$1")
    .split(/(`[^`\n]+`)/)
    .map((part, index) => (index % 2 ? part : anchorsAsLinks(part, kept)
      .replace(/<h([1-6])\b[^>]*>/gi, (_whole, level: string) => `\n\n${"#".repeat(Number(level))} `)
      .replace(/<\/?(?:br|p|div|h[1-6]|li|tr|table|ul|ol|blockquote|details|summary|hr|pre)\b[^>]*>/gi, "\n\n")
      .replace(/<\/?[a-zA-Z][^>]*>/g, "")
      .replace(/&(#39|[a-z]+);/gi, (whole, name: string) => (Object.hasOwn(ENTITIES, name.toLowerCase()) ? ENTITIES[name.toLowerCase()]! : whole))))
    .join("");
  const out: string[] = [];
  let region: string[] = [];
  const flush = () => { if (region.length) out.push(strip(region.join("\n"))); region = []; };
  const lines = markdown.split("\n");
  for (let index = 0; index < lines.length; index++) {
    const fence = /^\s{0,3}(`{3,}|~{3,})/.exec(lines[index]!);
    if (!fence) { region.push(lines[index]!); continue; }
    flush();
    const block = [lines[index]!];
    for (index++; index < lines.length; index++) { block.push(lines[index]!); if (lines[index]!.trimStart().startsWith(fence[1]!)) break; }
    out.push(block.join("\n"));
  }
  flush();
  return out.join("\n");
}

export function onlyAllowedHtml(html: string): boolean {
  for (const match of html.matchAll(/<[^>]*>?/g)) {
    const tag = match[0];
    const name = /^<\/?([a-z0-9]+)/.exec(tag)?.[1] ?? "";
    if (!ALLOWED_TAGS.has(name) || !tag.endsWith(">")) return false;
    if (tag === `<${name}>` || tag === `</${name}>`) continue;
    if (name === "a" && /^<a href="https?:\/\/[^"<>\s]*" target="_blank" rel="noopener noreferrer nofollow ugc">$/.test(tag)) continue;
    if (name === "ol" && /^<ol start="\d{1,9}">$/.test(tag)) continue;
    return false;
  }
  return true;
}

const plainLength = (html: string) => html.replace(/<[^>]*>/g, "").length;

function blockLines(html: string): number {
  if (html.startsWith("<ul") || html.startsWith("<ol")) return Math.max(1, html.split("<li>").length - 1);
  if (html.startsWith("<pre")) return Math.min(PREVIEW_LINES, html.split("\n").length);
  if (html.startsWith("<table")) return Math.max(1, html.split("<tr>").length - 1);
  return Math.max(1, Math.ceil(plainLength(html) / 90));
}

export function renderReadme(markdown: string, repo: string, parser: unknown = (globalThis as { Bun?: { markdown?: { render?: unknown } } }).Bun?.markdown?.render): RenderedReadme | null {

  const render = parser as typeof Bun.markdown.render;
  if (typeof render !== "function" || !/^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/.test(repo)) return null;
  const fromHtml = new Set<string>();
  const source = withoutHtml(markdown.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, "").replace(/\r\n?/g, "\n"), fromHtml);
  const block = (html: string) => `${html}${BLOCK}`;
  const inner = (children: string) => children.replaceAll(BLOCK, "");
  let output: string;
  try {
    output = render(source, {
      text: (text) => escapeHtml(text),
      html: () => "",
      heading: (children, meta) => { const level = Math.min(6, Math.max(3, (Number(meta?.level) || 1) + 2)); return children.trim() ? block(`<h${level}>${children}</h${level}>`) : ""; },
      paragraph: (children) => (children.replaceAll(IMAGE, "").trim() ? block(`<p>${children}</p>`) : ""),
      blockquote: (children) => (children.trim() ? block(`<blockquote>${inner(children)}</blockquote>`) : ""),
      code: (children) => block(`<pre><code>${children}</code></pre>`),
      list: (children, meta) => { const start = Number(meta?.start); return block(meta?.ordered ? `<ol${Number.isInteger(start) && start > 1 && start < 1e9 ? ` start="${start}"` : ""}>${inner(children)}</ol>` : `<ul>${inner(children)}</ul>`); },
      listItem: (children, meta) => `<li>${meta?.checked === true ? "☑ " : meta?.checked === false ? "☐ " : ""}${inner(children)}</li>`,
      hr: () => block("<hr>"),
      table: (children) => block(`<table>${children}</table>`),
      thead: (children) => `<thead>${children}</thead>`,
      tbody: (children) => `<tbody>${children}</tbody>`,
      tr: (children) => `<tr>${children}</tr>`,
      th: (children) => `<th>${inner(children)}</th>`,
      td: (children) => `<td>${inner(children)}</td>`,
      strong: (children) => `<strong>${children}</strong>`,
      emphasis: (children) => `<em>${children}</em>`,
      strikethrough: (children) => `<del>${children}</del>`,
      codespan: (children) => `<code>${children}</code>`,
      link: (children, meta) => {

        if (children.includes(IMAGE)) return "";
        const raw = String(meta?.href ?? "");
        const href = readmeHref(raw, repo) || (fromHtml.has(raw) ? htmlHref(raw) : "");
        return href && children.trim() ? `<a href="${escapeHtml(href)}" ${LINK_ATTRIBUTES}>${children}</a>` : children;
      },
      image: (children, meta) => {

        if (!children.trim()) return IMAGE;
        const href = readmeHref(String(meta?.src ?? ""), repo);
        return `${IMAGE}${href ? `<a href="${escapeHtml(href)}" ${LINK_ATTRIBUTES}>${children} (image)</a>` : children}`;
      },
    }, { noHtmlBlocks: true, noHtmlSpans: true, autolinks: { url: true, www: false, email: false }, headings: false });
  } catch {
    return null;
  }
  const blocks = output.replaceAll(IMAGE, "").split(BLOCK).map((part) => part.trim()).filter(Boolean);
  const html = blocks.join("\n");
  if (!blocks.length || !onlyAllowedHtml(html)) return null;
  const shown: string[] = [];
  let lines = 0;
  for (const part of blocks) {
    if (lines >= PREVIEW_LINES) break;
    const size = blockLines(part);
    shown.push(lines + size > PREVIEW_LINES ? part.replace(/<a [^>]*>|<\/a>/g, "") : part);
    lines += size;
  }
  return { html, preview: shown.join("\n"), more: shown.length < blocks.length || lines > PREVIEW_LINES };
}
