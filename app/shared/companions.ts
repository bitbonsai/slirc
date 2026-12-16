export interface CompanionLink {
  slug: string;
  label: string;

  url: string;

  slashCommand: string | null;

  icon: string | null;
}

export const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

export function companionUrl(companion: CompanionLink, values: { room?: string; args?: string }): string {
  const replace = (_match: string, key: string) => encodeURIComponent(key === "slug" ? companion.slug : key === "room" ? values.room ?? "" : values.args ?? "");
  return companion.url.replace(/\{(slug|room|args)\}/g, replace);
}
