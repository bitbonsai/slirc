// The vendored Glow renderer ships untyped; presentation.ts is its only caller.
export function glow(
  input: string | string[],
  opts?: string | { language?: string; prefix?: boolean; mark?: boolean },
): string;
