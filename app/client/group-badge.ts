import { badgeImage, badgeSnippet } from "@client/channels-page.ts";

// The README badge block, shown after a repository goes live and in Manage: the badge itself, drawn
// by shields.io, and the snippet for it in Markdown or HTML with its own copy button. The partial
// (group-badge.html) passes the project's slug to each call, so one block serves either place.
export type BadgeFormat = "markdown" | "html";

export function groupBadgeComponent() {
  return {
    format: "markdown" as BadgeFormat,
    // The slug whose snippet was just copied, and the slug whose image did not load.
    copied: "",
    failed: "",
    image: (slug: string) => badgeImage(location.origin, slug),
    page: (slug: string) => `${location.origin}/#${slug}-general`,
    snippet(slug: string): string { return badgeSnippet(location.origin, slug, this.format); },
    choose(format: BadgeFormat) { this.format = format; this.copied = ""; },
    // Arrow keys move between the two formats, as in any radio group.
    formatKey(this: any, event: KeyboardEvent) {
      if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) return;
      event.preventDefault();
      this.choose(this.format === "markdown" ? "html" : "markdown");
      const group = event.currentTarget as HTMLElement;
      this.$nextTick(() => group.querySelector<HTMLElement>('[aria-checked="true"]')?.focus());
    },
    async copy(slug: string): Promise<void> {
      try {
        await navigator.clipboard.writeText(this.snippet(slug));
        this.copied = slug;
        setTimeout(() => { if (this.copied === slug) this.copied = ""; }, 2000);
      } catch { /* the snippet stays selectable in its box */ }
    },
  };
}
