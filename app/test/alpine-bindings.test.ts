import "fake-indexeddb/auto";
import { expect, test } from "bun:test";
import { installBrowserShims } from "./support/browser-shims.ts";

const JS_GLOBALS_AND_KEYWORDS = new Set([
  "true", "false", "null", "undefined", "NaN", "Infinity", "this", "typeof", "void", "in", "of", "instanceof",
  "new", "delete", "return", "if", "else", "for", "while", "do", "switch", "case", "default", "break", "continue",
  "try", "catch", "finally", "throw", "const", "let", "var", "function", "async", "await", "yield", "class",
  "Array", "Object", "String", "Number", "Boolean", "Symbol", "BigInt", "Math", "Date", "JSON", "RegExp", "Map", "Set",
  "Promise", "Error", "URL", "URLSearchParams", "FormData", "Headers", "Response", "Request", "AbortController",
  "Intl", "Reflect", "Proxy", "Uint8Array", "Blob", "File", "FileReader", "CustomEvent", "Event", "KeyboardEvent",
  "parseInt", "parseFloat", "isNaN", "isFinite", "encodeURIComponent", "decodeURIComponent", "encodeURI", "decodeURI",
  "window", "document", "navigator", "location", "history", "localStorage", "sessionStorage", "console",
  "setTimeout", "clearTimeout", "setInterval", "clearInterval", "requestAnimationFrame", "cancelAnimationFrame",
  "queueMicrotask", "fetch", "alert", "confirm", "prompt", "matchMedia", "getComputedStyle", "getSelection", "HTMLElement", "Element", "Node",
  "globalThis", "self", "screen", "performance", "crypto", "clipboardData", "ClipboardEvent",
  "$el", "$refs", "$event", "$watch", "$nextTick", "$dispatch", "$root", "$data", "$id", "$store",
]);

function allKeys(value: unknown): Set<string> {
  const keys = new Set<string>();
  let cur: unknown = value;
  while (cur && typeof cur === "object" && cur !== Object.prototype) {
    for (const key of Object.getOwnPropertyNames(cur)) {
      if (key !== "constructor") keys.add(key);
    }
    cur = Object.getPrototypeOf(cur);
  }
  return keys;
}

function extractInlineObjectKeys(expr: string): Set<string> {
  const keys = new Set<string>();
  const trimmed = expr.trim();
  if (!trimmed.startsWith("{") || !trimmed.endsWith("}")) return keys;
  const inner = trimmed.slice(1, -1);
  let depth = 0;
  let quote: string | null = null;
  let start = 0;
  const parts: string[] = [];
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (quote) {
      if (ch === "\\") { i++; continue; }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") { quote = ch; continue; }
    if (ch === "{" || ch === "[" || ch === "(") depth++;
    else if (ch === "}" || ch === "]" || ch === ")") depth--;
    else if (ch === "," && depth === 0) {
      parts.push(inner.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(inner.slice(start));
  for (const part of parts) {
    const m = part.trim().match(/^(?:async\s+)?(?:get\s+|set\s+)?([A-Za-z_$][\w$]*)\s*(?::|\(|$)/);
    if (m) keys.add(m[1]);
  }
  return keys;
}

function parseXFor(expr: string): { locals: string[]; iterable: string } {
  const match = expr.trim().match(/^(?:(?:const|let|var)\s+)?(\([^)]+\)|[A-Za-z_$][\w$]*)\s+(?:in|of)\s+([\s\S]+)$/);
  if (!match) return { locals: [], iterable: expr };
  const lhs = match[1].replace(/^\(|\)$/g, "");
  const locals = lhs.split(",").map((s) => s.trim()).filter((s) => /^[A-Za-z_$][\w$]*$/.test(s));
  return { locals, iterable: match[2].trim() };
}

interface Token {
  type: "ident" | "punct" | "other";
  value: string;
}

function tokenize(code: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < code.length) {
    const ch = code[i];
    if (/\s/.test(ch)) { i++; continue; }
    if (ch === "'" || ch === '"') {
      i++;
      while (i < code.length) {
        if (code[i] === "\\") { i += 2; continue; }
        if (code[i] === ch) { i++; break; }
        i++;
      }
      tokens.push({ type: "other", value: "STR" });
      continue;
    }
    if (ch === "`") {
      i++;
      while (i < code.length) {
        if (code[i] === "\\") { i += 2; continue; }
        if (code[i] === "`") { i++; break; }
        if (code[i] === "$" && code[i + 1] === "{") {
          i += 2;
          let depth = 1;
          const start = i;
          while (i < code.length && depth > 0) {
            if (code[i] === "{") depth++;
            else if (code[i] === "}") depth--;
            if (depth > 0) i++;
          }
          tokens.push(...tokenize(code.slice(start, i)));
          if (code[i] === "}") i++;
          continue;
        }
        i++;
      }
      tokens.push({ type: "other", value: "TPL" });
      continue;
    }
    if (ch === "/" && code[i + 1] === "/") {
      while (i < code.length && code[i] !== "\n") i++;
      continue;
    }
    if (ch === "/" && code[i + 1] === "*") {
      i += 2;
      while (i < code.length && !(code[i] === "*" && code[i + 1] === "/")) i++;
      i += 2;
      continue;
    }
    if (ch === "/") {
      const prev = tokens[tokens.length - 1];
      const couldBeRegex = !prev || (prev.type === "punct" && prev.value !== ")" && prev.value !== "]") || (prev.type === "ident" && (prev.value === "return" || prev.value === "typeof" || prev.value === "in"));
      if (couldBeRegex) {
        let j = i + 1;
        let inClass = false;
        let closed = false;
        while (j < code.length && code[j] !== "\n") {
          if (code[j] === "\\") { j += 2; continue; }
          if (code[j] === "[") inClass = true;
          else if (code[j] === "]") inClass = false;
          else if (code[j] === "/" && !inClass) { closed = true; j++; break; }
          j++;
        }
        if (closed) {
          while (j < code.length && /[a-z]/i.test(code[j])) j++;
          tokens.push({ type: "other", value: "REGEX" });
          i = j;
          continue;
        }
      }
    }
    if (/[A-Za-z_$]/.test(ch)) {
      let j = i + 1;
      while (j < code.length && /[\w$]/.test(code[j])) j++;
      tokens.push({ type: "ident", value: code.slice(i, j) });
      i = j;
      continue;
    }
    if (/[0-9]/.test(ch)) {
      let j = i + 1;
      while (j < code.length && /[\w.]/.test(code[j])) j++;
      tokens.push({ type: "other", value: "NUM" });
      i = j;
      continue;
    }
    if (code.slice(i, i + 2) === "=>") {
      tokens.push({ type: "punct", value: "=>" });
      i += 2;
      continue;
    }
    if (code.slice(i, i + 2) === "?.") {
      tokens.push({ type: "punct", value: "?." });
      i += 2;
      continue;
    }
    tokens.push({ type: "punct", value: ch });
    i++;
  }
  return tokens;
}

function decodeEntities(raw: string): string {
  return raw.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'");
}

function freeIdentifiers(rawCode: string): string[] {
  const code = decodeEntities(rawCode);
  const tokens = tokenize(code);
  const declared = new Set<string>();

  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.type === "ident" && (t.value === "const" || t.value === "let" || t.value === "var")) {
      let depth = 0;
      let expectBinding = true;
      for (let j = i + 1; j < tokens.length; j++) {
        const cur = tokens[j];
        if (cur.type === "punct" && (cur.value === "(" || cur.value === "[" || cur.value === "{")) {
          if (expectBinding && depth === 0 && (cur.value === "{" || cur.value === "[")) {
            let k = j + 1;
            while (k < tokens.length && tokens[k].value !== "}" && tokens[k].value !== "]") {
              if (tokens[k].type === "ident" && tokens[k + 1]?.value !== ":") declared.add(tokens[k].value);
              k++;
            }
            j = k;
            expectBinding = false;
            continue;
          }
          depth++;
          continue;
        }
        if (cur.type === "punct" && (cur.value === ")" || cur.value === "]" || cur.value === "}")) { depth--; continue; }
        if (depth === 0 && cur.type === "punct" && cur.value === ";") break;
        if (depth === 0 && cur.type === "punct" && cur.value === ",") { expectBinding = true; continue; }
        if (depth === 0 && expectBinding && cur.type === "ident") {
          declared.add(cur.value);
          expectBinding = false;
        }
      }
    }
    if (t.type === "punct" && t.value === "=>") {
      const prev = tokens[i - 1];
      if (prev?.type === "ident") {
        declared.add(prev.value);
      } else if (prev?.type === "punct" && prev.value === ")") {
        let depth = 1;
        let j = i - 2;
        while (j >= 0 && depth > 0) {
          if (tokens[j].value === ")") depth++;
          else if (tokens[j].value === "(") depth--;
          else if (depth === 1 && tokens[j].type === "ident" && tokens[j - 1]?.value !== "=") {
            declared.add(tokens[j].value);
          }
          j--;
        }
      }
    }
  }

  const free: string[] = [];
  let braceContext: ("obj" | "block")[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    const prev = tokens[i - 1];
    const next = tokens[i + 1];

    if (t.type === "punct" && t.value === "{") {
      const isBlock = prev && (prev.value === "=>" || prev.value === ")" || prev.value === "else" || prev.value === "try" || prev.value === "finally" || prev.value === ";");
      braceContext.push(isBlock ? "block" : "obj");
      continue;
    }
    if (t.type === "punct" && t.value === "}") {
      braceContext.pop();
      continue;
    }
    if (t.type !== "ident") continue;
    if (JS_GLOBALS_AND_KEYWORDS.has(t.value) || declared.has(t.value)) continue;
    if (prev && (prev.value === "." || prev.value === "?.")) continue;
    if (next && next.value === ":" && braceContext[braceContext.length - 1] === "obj") continue;
    if (prev && prev.value === "function") continue;
    free.push(t.value);
  }
  return free;
}

const ALPINE_EXPR_ATTR = /^(?:x-(?:show|if|text|html|effect|init|model(?:\.[\w.-]+)?|bind:[\w:.-]+|on:[\w:.-]+)|:[\w:.-]+|@[\w:.-]+)$/;

test("every Alpine x-data and directive binding in index.html resolves against runtime scopes", async () => {
  installBrowserShims({ url: "https://bindings.test/" });
  const registered = new Map<string, (...args: any[]) => any>();
  const fakeAlpine = {
    reactive: <T extends object>(value: T) => value,
    nextTick: (cb?: () => void) => Promise.resolve().then(cb),
    effect: () => {},
    directive: () => {},
    data: (name: string, factory: (...args: any[]) => any) => { registered.set(name, factory); },
  };
  const { createClient } = await import("../client/runtime.ts");
  const { registerComponents } = await import("../client/main.ts");
  const client = createClient(fakeAlpine);
  registerComponents(fakeAlpine, client);

  const componentKeys = new Map<string, Set<string>>();
  for (const [name, factory] of registered) {
    let instance: unknown;
    try {
      instance = name === "pullRefresh" ? factory("list") : factory();
    } catch {
      instance = {};
    }
    componentKeys.set(name, allKeys(instance));
  }

  const shell = await Bun.file(new URL("../public/index.html", import.meta.url)).text();
  const scopes: Set<string>[] = [];
  const errors: string[] = [];

  const inScope = (ident: string) => scopes.some((scope) => scope.has(ident));

  await new HTMLRewriter()
    .on("*", {
      element(el) {
        const added: Set<string>[] = [];
        const xData = el.getAttribute("x-data");
        if (xData !== null) {
          const trimmed = xData.trim();
          if (trimmed === "" || trimmed === "{}") {
            added.push(new Set());
          } else if (trimmed.startsWith("{")) {
            added.push(extractInlineObjectKeys(trimmed));
          } else {
            const call = trimmed.match(/^([A-Za-z_$][\w$]*)(?:\(([\s\S]*)\))?$/);
            if (!call || !componentKeys.has(call[1])) {
              errors.push(`Unknown x-data component "${trimmed}" on <${el.tagName}>`);
              added.push(new Set());
            } else {
              if (call[2]) {
                for (const ident of freeIdentifiers(call[2])) {
                  if (!inScope(ident)) errors.push(`Unresolved "${ident}" in x-data="${trimmed}" on <${el.tagName}>`);
                }
              }
              added.push(componentKeys.get(call[1])!);
            }
          }
        }

        const xFor = el.getAttribute("x-for");
        if (xFor !== null) {
          const { locals, iterable } = parseXFor(xFor);
          for (const ident of freeIdentifiers(iterable)) {
            if (!inScope(ident) && !added.some((s) => s.has(ident))) {
              errors.push(`Unresolved "${ident}" in x-for="${xFor}" on <${el.tagName}>`);
            }
          }
          added.push(new Set(locals));
        }

        for (const s of added) scopes.push(s);

        for (const [attr, value] of el.attributes) {
          if (!ALPINE_EXPR_ATTR.test(attr) || !value.trim()) continue;
          if (attr === "x-data" || attr === "x-for") continue;
          for (const ident of freeIdentifiers(value)) {
            if (!inScope(ident)) {
              errors.push(`Unresolved "${ident}" in ${attr}="${value.slice(0, 80)}" on <${el.tagName}>`);
            }
          }
        }

        if (added.length) {
          el.onEndTag(() => {
            for (let k = 0; k < added.length; k++) scopes.pop();
          });
        }
      },
    })
    .transform(new Response(shell))
    .text();

  expect(errors).toEqual([]);
});
