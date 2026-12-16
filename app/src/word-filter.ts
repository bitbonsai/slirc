export const DEFAULT_BLOCKED_WORDS = ["nigger", "faggot", "kike", "spic", "chink", "wetback", "tranny"];

export function blockedWords(env: NodeJS.ProcessEnv = process.env): string[] {
  const raw = env.SLIRC_BLOCKED_WORDS;
  if (raw === undefined) return DEFAULT_BLOCKED_WORDS;
  return raw.split(",").map((word) => word.trim().toLowerCase()).filter(Boolean);
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
let cached: { key: string; pattern: RegExp | null } = { key: "", pattern: null };
function pattern(words: string[]): RegExp | null {
  const key = words.join(",");
  if (cached.key !== key) {

    cached = { key, pattern: words.length ? new RegExp(`(?<![\\p{L}\\p{N}])(?:${words.map(escapeRegExp).join("|")})(?:s|es)?(?![\\p{L}\\p{N}])`, "iu") : null };
  }
  return cached.pattern;
}

export function hasBlockedWord(text: string, words = blockedWords()): boolean {
  return !!pattern(words)?.test(text.normalize("NFKC"));
}
