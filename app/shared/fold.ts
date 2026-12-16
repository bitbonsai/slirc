export type CaseMapping = "ascii" | "rfc1459" | "strict-rfc1459";

export function foldIdentifier(value: string, mapping: CaseMapping = "ascii"): string {
  const lower = value.replace(/[A-Z]/g, (ch) => ch.toLowerCase());
  if (mapping === "ascii") return lower;
  return lower.replace(/[\[\]\\^]/g, (ch) =>
    ({ "[": "{", "]": "}", "\\": "|", "^": mapping === "rfc1459" ? "~" : "^" })[ch]!);
}

export function foldText(value: unknown): string {
  return String(value ?? "").toLowerCase();
}
