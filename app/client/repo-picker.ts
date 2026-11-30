// The repository picker on the Channels page: one search field with a short list of matches
// under it, then Connect. The page (channels-page.ts) holds the repositories GitHub listed and
// connects the one picked; this holds what is typed, which match is highlighted and which is chosen.

// A repository the picker offers (github-connect.ts PickItem).
export type PickItem = { name: string; fullName: string; description: string; pushedAt: string };
export const PICK_SHOWN = 8;

// The first PICK_SHOWN repositories whose full name or description holds every typed word, in the
// order given, which is most recently pushed first. Nothing typed shows the first ones.
export function pickMatches(repos: PickItem[], typed: string): PickItem[] {
  const words = typed.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const hits = words.length ? repos.filter((repo) => { const text = `${repo.fullName} ${repo.description}`.toLowerCase(); return words.every((word) => text.includes(word)); }) : repos;
  return hits.slice(0, PICK_SHOWN);
}

type Page = { connectPick: PickItem[]; connectBusy: boolean; connectLoading: string; pickRepo: (repo: string) => Promise<void> };

export function repoPickerComponent(page: Page) {
  return {
    query: "",
    chosen: "",
    open: false,
    active: -1,
    get repos(): PickItem[] { return page.connectPick; },
    get busy(): boolean { return page.connectBusy; },
    get connecting(): boolean { return page.connectBusy && page.connectLoading.startsWith("Connecting"); },

    // A new list from GitHub starts the search over.
    init(this: any) { this.$watch("repos", () => this.reset()); },
    reset() { this.query = ""; this.chosen = ""; this.open = false; this.active = -1; },

    matches(): PickItem[] { return pickMatches(page.connectPick, this.query); },
    noMatch(): boolean { return this.open && !!this.query.trim() && !this.matches().length; },

    typed() {
      this.open = true;
      this.active = this.matches().length ? 0 : -1;
      // Typing again means choosing again, unless it is exactly the chosen name.
      if (this.query.trim().toLowerCase() !== this.chosen.toLowerCase()) this.chosen = "";
    },

    pick(repo: PickItem) { this.chosen = repo.fullName; this.query = repo.fullName; this.open = false; this.active = -1; },

    connect() { if (this.chosen && !this.busy) void page.pickRepo(this.chosen); },

    // Arrow keys move through the matches, Enter takes the highlighted one (or connects the chosen
    // one when the list is closed), and Esc closes the list.
    keydown(event: KeyboardEvent) {
      const matches = this.matches();
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        if (!matches.length) return;
        if (!this.open) { this.open = true; this.active = event.key === "ArrowDown" ? 0 : matches.length - 1; return; }
        this.active = (this.active + (event.key === "ArrowDown" ? 1 : -1) + matches.length) % matches.length;
      } else if (event.key === "Enter") {
        event.preventDefault();
        if (this.open && matches[this.active]) this.pick(matches[this.active]!);
        else this.connect();
      } else if (event.key === "Escape" && this.open) {
        event.preventDefault(); event.stopPropagation();
        this.open = false; this.active = -1;
      }
    },

    // The search field, as a combobox that owns the list below it.
    field: {
      ":aria-expanded"(this: any) { return String(this.open && this.matches().length > 0); },
      ":aria-activedescendant"(this: any) { return this.open && this.active >= 0 ? `repo-picker-option-${this.active}` : null; },
      ":disabled"(this: any) { return this.busy; },
      "@input"(this: any) { this.typed(); },
      "@focus"(this: any) { this.open = true; },
      "@click"(this: any) { this.open = true; },
      "@blur"(this: any) { this.open = false; },
      "@keydown"(this: any, event: KeyboardEvent) { this.keydown(event); },
    },

    // One match in the list. Pressing it chooses it without taking focus from the field.
    option(index: number, repo: PickItem) {
      return {
        id: `repo-picker-option-${index}`,
        ":class": () => index === this.active && "active",
        ":aria-selected": () => String(index === this.active),
        "@mouseenter": () => { this.active = index; },
        "@mousedown.prevent": () => { this.pick(repo); },
      };
    },
  };
}
