// Companion apps: links to small outside apps that sit next to Slirc (a links board, a roadmap,
// anything with a URL). Nothing runs in-process; Slirc renders a link, can forward one slash
// command, and can hand the companion a signed statement of who the member is.

export interface CompanionLink {
  slug: string;
  label: string;
  /** https:// address, or a relative /apps/<slug> page on this instance. */
  url: string;
  /** Optional /command that forwards arguments to the companion. */
  slashCommand: string | null;
  /** Optional Lucide icon name; the link falls back to an external-link glyph. */
  icon: string | null;
}

export const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

// {slug}, {room} and {args} are filled in and encoded: a room name starts with `#`, and arguments
// are whatever someone typed, so neither can be pasted into a URL raw.
export function companionUrl(companion: CompanionLink, values: { room?: string; args?: string }): string {
  const replace = (_match: string, key: string) => encodeURIComponent(key === "slug" ? companion.slug : key === "room" ? values.room ?? "" : values.args ?? "");
  return companion.url.replace(/\{(slug|room|args)\}/g, replace);
}
