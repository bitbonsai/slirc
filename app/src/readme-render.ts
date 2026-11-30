// A repository's README as safe HTML for the intro card in a group's #general. The Markdown is
// untrusted text from GitHub; this is the only place it becomes markup, and it happens on the
// server, once, when the README is fetched.
//
// Bun's Markdown parser does the reading (Bun.markdown.render). By itself it is not safe: with no
// callbacks it hands raw HTML straight through, and every callback receives raw, unescaped text.
// So every callback is defined here, and the rules are:
//   - `text` escapes everything. All other callbacks only wrap what `text` already escaped.
//   - Only the tags in ALLOWED_TAGS are ever written, with no attributes except the three on a
//     link. Nothing from the README becomes a class, a style, an id or an event handler.
//   - Raw HTML is parsed as plain text (noHtmlBlocks, noHtmlSpans) and the `html` callback returns
//     nothing, so a tag in a README can only ever come out escaped. Before parsing, tags are also
//     taken out of the source so the card does not show "<p align=center>" as words. One tag is
//     kept as what it means: an <a> whose href is an absolute http or https address becomes a
//     Markdown link to it, its words without their tags, and every other attribute is dropped.
//   - A link is written only for an https address, or an http one that came from such an <a>.
//     A relative Markdown link or an anchor points at the repository on GitHub. javascript:,
//     data:, mailto:, a plain http: Markdown link and the rest stay plain words.
//   - No <img> is ever written: a browser must not ask another site for a picture. An image inside
//     a link (a badge) is dropped; any other image becomes a link named by its alt text.
//   - The finished HTML is checked once more against the same list of tags and attributes. If
//     anything else is found, there is no README card at all.
// On a Bun without Bun.markdown.render nothing is rendered and the group shows no card.

const ALLOWED_TAGS = new Set(["h3", "h4", "h5", "h6", "p", "blockquote", "pre", "code", "ul", "ol", "li", "hr", "table", "thead", "tbody", "tr", "th", "td", "strong", "em", "del", "a"]);
const LINK_ATTRIBUTES = 'target="_blank" rel="noopener noreferrer nofollow ugc"';
// Marks used while rendering and removed at the end. A README cannot contain them: they are
// stripped from the source first.
const IMAGE = String.fromCharCode(3), BLOCK = String.fromCharCode(4);
const PREVIEW_LINES = 6;

export type RenderedReadme = { html: string; preview: string; more: boolean };

const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (char) => (char === "&" ? "&amp;" : char === "<" ? "&lt;" : char === ">" ? "&gt;" : char === '"' ? "&quot;" : "&#39;"));

// Where a README link leads, or "" when it may not be a link at all.
export function readmeHref(raw: string, repo: string): string {
  const value = raw.trim();
  if (!value || /[\x00-\x20]/.test(value)) return "";
  const home = `https://github.com/${repo}`;
  try {
    // A scheme of its own must be https. "javascript:", "data:", "mailto:" and "http:" end here.
    if (/^[a-z][a-z0-9+.-]*:/i.test(value)) {
      const url = new URL(value);
      return url.protocol === "https:" && !url.username && !url.password ? url.href : "";
    }
    if (value.startsWith("//") || value.startsWith("/")) return "";
    if (value.startsWith("#")) return `${home}${value}`;
    const url = new URL(value, `${home}/blob/HEAD/`);
    // A path that climbs out of the repository does not get to name another one.
    return url.origin === "https://github.com" && url.pathname.startsWith(`/${repo}/`) ? url.href : "";
  } catch {
    return "";
  }
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", "#39": "'" };
const decodeEntities = (text: string) => text.replace(/&(#39|[a-z]+);/gi, (whole, name: string) => (Object.hasOwn(ENTITIES, name.toLowerCase()) ? ENTITIES[name.toLowerCase()]! : whole));

// An address from an HTML <a> in a README: absolute http or https with no user or password, or "".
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

// <a href="https://x">words</a> as [words](https://x), the address noted in `kept` so the link
// callback allows it. Any other <a> is left for the pass below, which keeps only its words.
function anchorsAsLinks(text: string, kept: Set<string>): string {
  return text.replace(/<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi, (whole, attributes: string, inside: string) => {
    const quoted = /(?:^|\s)href\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i.exec(attributes);
    const href = htmlHref(quoted?.[1] ?? quoted?.[2] ?? quoted?.[3] ?? "");
    if (!href) return whole;
    // An <img> alone inside the link, a badge, leaves no words and no link.
    const words = inside.replace(/<[^>]*>/g, "").replace(/[[\]\\]/g, "\\$&").replace(/\s+/g, " ").trim();
    if (!words) return "";
    const target = href.replace(/[()]/g, (char) => (char === "(" ? "%28" : "%29"));
    kept.add(target);
    return `[${words}](${target})`;
  });
}

// For looks only: raw HTML taken out of the Markdown source, its words kept, so the card reads
// cleanly. Script, style and the like go with their contents, comments go, <h1>..<h6> become
// Markdown headings, other tags are removed. Fenced code and `inline code` are left alone.
export function withoutHtml(markdown: string, kept: Set<string> = new Set()): string {
  const strip = (text: string) => text
    .replace(/<!--[\s\S]*?(?:-->|$)/g, "")
    .replace(/<(script|style|iframe|object|embed|noscript|template|svg|math)\b[\s\S]*?(?:<\/\1\s*>|$)/gi, "")
    // <https://example.com> is Markdown's own way to write a link, not a tag.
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

// The last word on what leaves this file: every tag must be one of ours, written the way we
// write it. Anything else means a rule above was broken, and the answer is no card.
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
// About how many lines a top-level block takes in the card.
function blockLines(html: string): number {
  if (html.startsWith("<ul") || html.startsWith("<ol")) return Math.max(1, html.split("<li>").length - 1);
  if (html.startsWith("<pre")) return Math.min(PREVIEW_LINES, html.split("\n").length);
  if (html.startsWith("<table")) return Math.max(1, html.split("<tr>").length - 1);
  return Math.max(1, Math.ceil(plainLength(html) / 90));
}

// The README as HTML this server built, or null: nothing to show, a Bun without the parser, or
// output that failed the last check. `preview` is the opening for the collapsed card: whole blocks
// up to about six lines. The block that runs past the sixth line is clipped by the card, so its
// links are written as plain words there: nothing a reader cannot see can take focus.
export function renderReadme(markdown: string, repo: string, parser: unknown = (globalThis as { Bun?: { markdown?: { render?: unknown } } }).Bun?.markdown?.render): RenderedReadme | null {
  // The app's image follows Bun 1.x, and an older Bun has no Markdown parser: then, no card.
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
        // A badge: an image that is itself a link. Dropped whole.
        if (children.includes(IMAGE)) return "";
        const raw = String(meta?.href ?? "");
        const href = readmeHref(raw, repo) || (fromHtml.has(raw) ? htmlHref(raw) : "");
        return href && children.trim() ? `<a href="${escapeHtml(href)}" ${LINK_ATTRIBUTES}>${children}</a>` : children;
      },
      image: (children, meta) => {
        // Never an <img>. With words to stand for it, a link to the picture; without, nothing.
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
