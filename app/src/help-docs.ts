import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { configuredAppOrigin } from "./request-security.ts";

export type Chunk = { doc: string; title: string; path: string; text: string; section?: string; lead?: boolean };
export type Hit = Chunk & { score: number };
export type Answer = { kind: "answer" | "react" | "unknown" | "smalltalk"; text: string; source: string };

const STOPWORDS = new Set(["the", "a", "an", "and", "or", "of", "to", "in", "is", "are", "do", "does", "how", "what", "where", "when", "why", "who", "can", "i", "my", "me", "it", "for", "on", "with", "that", "this", "be", "you", "your", "we", "us", "they", "them", "their", "at", "as", "if", "from", "not", "no", "but", "so", "just", "even", "okay", "ok", "there", "about", "work", "works", "today", "use", "uses", "using", "get", "gets", "want", "like", "need", "know", "see", "look", "thing", "things", "way"]);

const PHRASES: [RegExp, string][] = [
  [/\b(direct[ -]messag(e|es|ing)|private messages?|pms?|dms?)\b/g, " dm "],
  [/\binvite[ -]only\b/g, " invite private "],

  [/\bhome ?screen\b/g, " homescreen install "],
  [/\bturn(s|ed|ing)?( \w+)? on\b/g, " enable "],
  [/\bturn(s|ed|ing)?( \w+)? off\b/g, " disable "],
];
const SYNONYMS: Record<string, string> = Object.fromEntries([
  ...["start", "starts", "started", "starting", "make", "makes", "making", "creates", "created", "creating", "creation"].map((word) => [word, "create"]),
  ...["secret", "secrets"].map((word) => [word, "private"]),
  ...["person", "contact", "contacts", "user", "users", "someone"].map((word) => [word, "people"]),
]);

export function docsUrl(env: NodeJS.ProcessEnv = process.env): string {
  return new URL("/docs", configuredAppOrigin(env)).href;
}

export function instanceHost(env: NodeJS.ProcessEnv = process.env): string {
  return new URL(configuredAppOrigin(env)).hostname;
}

export const SMALLTALK_REPLY = "Happy to help. Ask me anything about Slirc.";

const READ_ONLY = "I only read those guides and the conversations I'm in, and I can't change settings or act for you.";
export function selfReply(): string {
  return `I'm help, a bot that answers questions about Slirc from its guides at ${docsUrl()}. ${READ_ONLY} Try "how do I invite someone?" or "how do reminders work?"`;
}

export function modelReply(): string {
  return "I answer by matching words in the Slirc guides, without a model. I only read the Slirc guides.";
}
export const NUDGE_REPLY = `Ask me something about Slirc, like "how do I add my phone?" or "how do I make a private channel?"`;

export function firstStepsReply(): string {
  return `Your first steps and a few things worth trying are at ${new URL("/welcome", configuredAppOrigin()).href}. Ask me anything about Slirc too.`;
}

const LEAD = String.raw`^(?:(?:hi|hey|hello|so|ok(?:ay)?|and)[\s,!.]+)?`;
const END = String.raw`[\s?!.]*$`;
const GREETING = /^(?:hi|hey|hello|hiya|howdy|yo|g'?day|good (?:morning|afternoon|evening))(?:\s+(?:there|help|all|everyone))?[\s!.,]*$/i;
const ABOUT_HELP = new RegExp(`${LEAD}(?:help|are you a bot|(?:what can you |can you )?tell me about yourself|who are you|what are you|what (?:can|do) you do|what can you help(?: me)? with|how can you help(?: me)?|introduce yourself)${END}`, "i");
const FIRST_STEPS = new RegExp(`${LEAD}(?:what (?:can|should) i do(?: here)?|where (?:do|should) i start|how do i (?:get started|start))${END}`, "i");

const MODEL_WORD = /\b(?:models?|llms?|gpt|chatgpt|claude|gemini|llama|mistral|openai|anthropic|haiku|mimo|language model|ai)\b/i;
const MODEL_ABOUT = /\b(?:you|your|you're|this|help|behind|powers?|powered|running|run|use|using|built)\b/i;

const DEVICE = /\b(?:phone|iphone|android|ipad|laptop|computer|browser|agents?|bots?|claude code|codex|opencode|pi)\b/i;

export const PRODUCT = new RegExp(`${LEAD}(?:what(?:'s| is) (?:slirc|this(?: app| place)?)(?: for)?|what (?:can|does) slirc do|tell me about slirc)${END}`, "i");
const VAGUE = new RegExp(`${LEAD}(?:now|then|next|what now|now what|what next|what else)${END}|^(?:and|so)${END}`, "i");

export function fixedReply(question: string): Answer | null {
  const text = question.trim();
  if (GREETING.test(text)) return { kind: "smalltalk", text: SMALLTALK_REPLY, source: "" };
  if (text.length <= 80 && MODEL_WORD.test(text) && MODEL_ABOUT.test(text) && !DEVICE.test(text)) return { kind: "answer", text: modelReply(), source: "" };
  if (ABOUT_HELP.test(text)) return { kind: "answer", text: selfReply(), source: "" };
  if (FIRST_STEPS.test(text)) return { kind: "answer", text: firstStepsReply(), source: "" };
  if (VAGUE.test(text)) return { kind: "answer", text: NUDGE_REPLY, source: "" };
  return null;
}

const QUESTION = /\?|\b(how|what|when|where|who|which|why|can|could|should|do|does|is|are|will|would)\b|\b(have|has|need|needs|want|wants|looking|trying|tell|show|explain|help)\b[^.!?]{0,80}\b(i|me|us|you|we|my|your|our|scripts?|bots?|channels?|accounts?|connect|create|run|use|do)\b/i;

function stem(word: string): string {
  if (SYNONYMS[word]) return SYNONYMS[word];
  return word.length > 3 && word.endsWith("s") && !word.endsWith("ss") ? word.slice(0, -1) : word;
}

export function words(text: string): string[] {
  const folded = PHRASES.reduce((value, [pattern, replacement]) => value.replace(pattern, replacement), text.toLowerCase());
  return folded.match(/[a-z0-9']+/g)?.filter((word) => word.length > 1 && !STOPWORDS.has(word)).map(stem) || [];
}

function frontMatter(markdown: string): { meta: Record<string, string>; body: string } {
  const lines = markdown.split("\n");
  const meta: Record<string, string> = {};
  let index = 0;
  for (; index < lines.length; index++) {
    if (!lines[index].trim()) break;
    const match = lines[index].match(/^([a-z-]+):\s*(.*)$/);
    if (match) meta[match[1]] = match[2];
  }
  return { meta, body: lines.slice(index).join("\n") };
}

export function docsDir(): string {
  return process.env.HELP_DOCS_DIR || join(import.meta.dir, "..", "docs");
}

export function loadDocs(dir = docsDir(), host = instanceHost()): Chunk[] {
  const chunks: Chunk[] = [];

  for (const file of readdirSync(dir).filter((name) => name.endsWith(".md") && name !== "design.md").sort()) {
    const doc = file.replace(/\.md$/, "");
    const source = readFileSync(join(dir, file), "utf8").replaceAll("{{host}}", host);
    const { meta, body } = frontMatter(source);
    const title = meta.title || doc;
    if (meta.lead) chunks.push({ doc, title, path: file, text: clean(meta.lead), section: "", lead: true });
    let section = "";
    for (const block of body.replace(/```[\s\S]*?```/g, "\n\n").split(/\n\s*\n/)) {
      const heading = block.trim().match(/^#{2,4}\s+(.+?)\s*(?:\n([\s\S]*))?$/);
      if (heading) section = clean(heading[1]);
      const text = clean(heading ? heading[2] || "" : block);
      if (text.length > 24 && !isNavigation(text)) chunks.push({ doc, title, path: file, text, section });
    }
  }
  return chunks;
}

function clean(text: string): string {
  return text.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
}

function isNavigation(text: string): boolean {
  return /^read next/i.test(text) || (text.match(/\]\(\/docs\//g)?.length || 0) > 1;
}

let cached: Chunk[] | null = null;

export function corpus(): Chunk[] {
  if (!cached) cached = loadDocs();
  return cached;
}

export function searchDocs(question: string, chunks = corpus(), limit = 4): Hit[] {
  const query = [...new Set(words(question))];
  if (!query.length) return [];

  const tokenised = chunks.map((chunk) => words(`${chunk.title} ${chunk.section || ""} ${chunk.text}`));
  const lengths = tokenised.map((list) => list.length);
  const average = lengths.reduce((sum, length) => sum + length, 0) / Math.max(1, chunks.length);
  const documentFrequency = new Map<string, number>();
  for (const list of tokenised) {
    const present = new Set(list);
    for (const token of query) if (present.has(token)) documentFrequency.set(token, (documentFrequency.get(token) || 0) + 1);
  }
  const k1 = 1.2;
  const b = 0.75;

  const definition = /^\s*(what|who|which)\b|\bexplain\b/i.test(question) && query.length <= 3;
  const ranked = chunks
    .map((chunk, index) => {
      const list = tokenised[index];
      const length = lengths[index] || 1;
      let score = 0;
      for (const token of query) {
        const frequency = list.filter((word) => word === token).length;
        if (!frequency) continue;
        const seen = documentFrequency.get(token) || 1;
        const idf = Math.log(1 + (chunks.length - seen + 0.5) / (seen + 0.5));
        score += idf * (frequency * (k1 + 1)) / (frequency + k1 * (1 - b + b * length / average));
      }

      if (score > 0 && words(chunk.title).some((token) => query.includes(token))) score *= 1.5;

      const heading = words(chunk.section || "");
      if (score > 0 && heading.some((token) => query.includes(token))) score *= query.every((token) => heading.includes(token)) ? 3 : 1.5;
      if (score > 0 && chunk.lead) score *= definition ? 2 : 1.3;
      return { ...chunk, score };
    })
    .filter((hit) => hit.score > 0)
    .sort((a, b) => b.score - a.score);

  const byDoc = new Map<string, { score: number; hits: Hit[] }>();
  for (const hit of ranked) {
    const entry = byDoc.get(hit.doc) || { score: 0, hits: [] };
    if (entry.hits.length < 3) {
      entry.score += hit.score;
      entry.hits.push(hit);
    }
    byDoc.set(hit.doc, entry);
  }
  const hits: Hit[] = [];
  for (const entry of [...byDoc.values()].sort((a, b) => b.score - a.score)) {
    for (const hit of entry.hits.slice(0, 2)) hits.push(hit);
    if (hits.length >= limit) break;
  }
  return hits.slice(0, limit);
}

function excerpt(hits: Hit[], limit = 260): string {
  for (const hit of hits) {
    const text = hit.text
      .replace(/^#{1,6}\s*/gm, "")
      .replace(/\*\*/g, "")
      .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
      .replace(/^\s*[-*]\s*/gm, "")
      .replace(/\s+/g, " ")
      .trim();
    const sentences = text.split(/(?<=\.)\s/).filter((sentence) => sentence.split(" ").length > 3);
    const answer = (sentences.slice(0, 2).join(" ") || text).trim();
    if (answer.length > 40) return answer.length > limit ? `${answer.slice(0, limit).trimEnd()}…` : answer;
  }
  return hits.length ? hits[0].text.slice(0, limit) : "";
}

export function plainRelativeLinks(text: string): string {
  return text.replace(/\[([^\]]+)\]\((?!https?:\/\/)[^)]*\)/g, "$1").replace(/ — /g, ", ");
}

export function docUrl(doc: string, section = ""): string {
  const base = docsUrl();
  const page = doc === "home" ? `${base}/` : `${base}/${doc}`;
  const anchor = sectionAnchor(section);
  return anchor ? `${page}#${anchor}` : page;
}

export function sourceLabel(source: string): string {
  return source.replace(/^https?:\/\//, "").replace(/#.*$/, "").replace(/\/$/, "");
}

export function sectionAnchor(section: string): string {
  return section
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/[`*_]/g, "")
    .toLowerCase().trim()
    .replace(/[^a-z0-9\s-]/g, "")
    .replace(/\s+/g, "-");
}

export function citedHit(hits: Hit[]): Hit {
  return hits.find((hit) => hit.doc !== "home") || hits[0];
}

export function wellMatched(question: string, hits: Hit[]): boolean {
  const query = [...new Set(words(question))];
  for (const hit of hits) {
    if (words(`${hit.title} ${hit.section || ""}`).some((token) => query.includes(token))) return true;
    const body = new Set(words(hit.text));
    if (query.filter((token) => body.has(token)).length > 1) return true;
  }
  return false;
}

export async function answerFromDocs(question: string, options: { corpus?: Chunk[]; conversation?: string } = {}): Promise<Answer> {

  const fixed = fixedReply(question);
  if (fixed) return fixed;
  const chunks = options.corpus || corpus();

  const asked = (options.conversation || "").split("\n")
    .filter((line) => !/^Help:/.test(line) && !(line.startsWith("Person: ") && fixedReply(line.slice(8)))).join("\n");
  const searchQuestion = asked.trim() ? `${asked}\n${question}` : question;

  const product = PRODUCT.test(question.trim());
  const about = chunks.find((chunk) => chunk.doc === "about" && chunk.lead);
  const hits = product && about ? [{ ...about, score: 1 }, ...searchDocs("what is Slirc?", chunks, 5)] : searchDocs(searchQuestion, chunks, 6);

  if (!hits.length || (!product && !wellMatched(question, hits))) {
    const asksForHelp = QUESTION.test(question) && !/^how are (you|we)\b/i.test(question.trim());
    return asksForHelp
      ? { kind: "unknown", text: `I could not find that in the docs. ${docsUrl()} has the guides.`, source: "" }
      : { kind: "react", text: "", source: "" };
  }
  const cited = product ? hits[0] : citedHit(hits);
  return { kind: "answer", text: excerpt(hits), source: docUrl(cited.doc, cited.section) };
}
