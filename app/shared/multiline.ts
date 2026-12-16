export const IRC_LINE_BYTES = 512;

export const MAX_SOURCE_BYTES = 1 + 32 + 1 + 20 + 1 + 64 + 1;
export const CONCAT_TAG = "draft/multiline-concat";

export type WirePart = { text: string; concat: boolean };

const encoder = new TextEncoder();
const byteLength = (text: string) => encoder.encode(text).length;

export function wireParts(text: string, target: string): WirePart[] {
  const budget = IRC_LINE_BYTES - 2 - MAX_SOURCE_BYTES - byteLength(`PRIVMSG ${target} :`);
  const parts: WirePart[] = [];
  for (const line of text.split("\n")) {
    let rest = line;
    let concat = false;
    do {
      let piece = "";
      let bytes = 0;
      for (const char of rest) {
        const size = byteLength(char);
        if (bytes + size > budget) break;
        piece += char;
        bytes += size;
      }
      parts.push({ text: piece, concat });
      rest = rest.slice(piece.length);
      concat = true;
    } while (rest);
  }
  return parts;
}

export function joinParts(parts: WirePart[]): string {
  let text = "";
  parts.forEach((part, index) => {
    text += (index > 0 && !part.concat ? "\n" : "") + part.text;
  });
  return text;
}

export function isConcat(tags?: Record<string, string> | null): boolean {
  return !!tags && Object.prototype.hasOwnProperty.call(tags, CONCAT_TAG);
}
