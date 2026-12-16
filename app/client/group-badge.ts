import { badgeImage, badgeSnippet } from "@client/channels-page.ts";

export type BadgeFormat = "markdown" | "html";

export function groupBadgeComponent() {
  return {
    format: "markdown" as BadgeFormat,

    copied: "",
    failed: "",
    image: (slug: string) => badgeImage(location.origin, slug),
    page: (slug: string) => `${location.origin}/#${slug}-general`,
    snippet(slug: string): string { return badgeSnippet(location.origin, slug, this.format); },
    choose(format: BadgeFormat) { this.format = format; this.copied = ""; },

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
      } catch { }
    },
  };
}
