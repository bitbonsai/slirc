import { HELP_TOPICS, filterHelpTopics, type HelpTopic } from "@client/help.ts";
import { hiddenCommands } from "@client/commands.ts";
import { rankJump, type JumpRow } from "@client/jump.ts";
import { hasGlobalSearchCriteria, hasSearchCriteria, parseGlobalSearchQuery, parseSearchQuery, type SearchHit, type SearchKind, type SearchResult, type SearchScope } from "@client/search.ts";
import type { LoadOlderResult } from "@client/sync.ts";

export function helpDialogComponent(): Record<string, unknown> {
  return {
    query: "",
    index: 0,
    _dialog: null as HTMLDialogElement | null,
    _onOpen: null as (() => void) | null,
    init(this: any): void {
      this._dialog = document.querySelector<HTMLDialogElement>("#help-dialog");
      this._onOpen = (): void => {
        this.query = "";
        this.index = 0;
        void this.$nextTick(() => {
          if (this._dialog && !this._dialog.open) this._dialog.showModal();
          this.$refs.search?.focus();
        });
      };
      window.addEventListener("slirc:help-open", this._onOpen);
    },
    destroy(this: any): void {
      if (this._onOpen) window.removeEventListener("slirc:help-open", this._onOpen);
      this._onOpen = null;
      this._dialog = null;
    },
    filtered(this: any): HelpTopic[] {
      const hidden = Array.isArray(this.helpers) ? hiddenCommands(this.helpers, this.isAdmin === true) : [];
      return filterHelpTopics(HELP_TOPICS, this.query).filter((topic) => !hidden.some((name) => topic.command.startsWith(`/${name}`)));
    },
    onInput(this: any, event: Event): void {
      const target = event.target;
      if (target instanceof HTMLInputElement) this.query = target.value;
      this.index = 0;
    },
    move(this: any, step: number): void {
      const list = this.filtered();
      if (!list.length) return;
      this.index = (this.index + step + list.length) % list.length;
      void this.$nextTick(() => this.$refs.list?.querySelector('[role="option"][aria-selected="true"]')?.scrollIntoView({ block: "nearest" }));
    },
    keydown(this: any, event: KeyboardEvent): void {
      if (event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;
      if (event.key === "Escape") { event.preventDefault(); this.close(); return; }
      if (event.key === "ArrowDown") { event.preventDefault(); this.move(1); return; }
      if (event.key === "ArrowUp") { event.preventDefault(); this.move(-1); return; }
      if (event.key === "Enter") {
        event.preventDefault();
        const list = this.filtered();
        if (list[this.index]) this.choose(list[this.index]!);
      }
    },
    choose(this: any, topic?: HelpTopic): void {
      const row = topic ?? this.filtered()[this.index];
      if (!row) return;
      this.close();
      window.dispatchEvent(new CustomEvent("slirc:help-pick", { detail: { row } }));
    },
    close(this: any): void {
      this.query = "";
      this.index = 0;
      this._dialog?.close();
    },
  };
}

// Cmd+K palette. The parent hands it the rows at open time; picking one comes back as
// `slirc:jump-pick` because the parent owns routing. Focus stays in the input (a combobox) and
// aria-activedescendant names the highlighted option, so screen readers follow the arrows.
// Closing without a pick puts focus back where it was.
export function jumpDialogComponent(): Record<string, unknown> {
  return {
    query: "",
    index: 0,
    rows: [] as JumpRow[],
    _dialog: null as HTMLDialogElement | null,
    _invoker: null as HTMLElement | null,
    _onOpen: null as ((event: Event) => void) | null,
    _onToggle: null as (() => void) | null,
    init(this: any): void {
      this._dialog = document.querySelector<HTMLDialogElement>("#jump-dialog");
      this._onOpen = (event: Event): void => {
        if (this._dialog?.open) { this.close(); return; }
        const active = document.activeElement as HTMLElement | null;
        this._invoker = active && active !== document.body && typeof active.focus === "function" ? active : null;
        this.rows = (event as CustomEvent<{ rows: JumpRow[] }>).detail.rows;
        this.query = "";
        this.index = 0;
        void this.$nextTick(() => {
          if (this._dialog && !this._dialog.open) this._dialog.showModal();
          this.$refs.search?.focus();
        });
      };
      window.addEventListener("slirc:jump-open", this._onOpen);
    },
    destroy(this: any): void {
      if (this._onOpen) window.removeEventListener("slirc:jump-open", this._onOpen);
      this._onOpen = null;
      this._dialog = null;
      this._invoker = null;
    },
    filtered(this: any): JumpRow[] {
      return rankJump(this.rows, this.query);
    },
    activeId(this: any): string | null {
      return this.filtered()[this.index] ? `jump-option-${this.index}` : null;
    },
    onInput(this: any, event: Event): void {
      const target = event.target;
      if (target instanceof HTMLInputElement) this.query = target.value;
      this.index = 0;
    },
    move(this: any, step: number): void {
      const count = this.filtered().length;
      if (!count) return;
      this.index = (this.index + step + count) % count;
      void this.$nextTick(() => this.$refs.list?.querySelector('[role="option"][aria-selected="true"]')?.scrollIntoView({ block: "nearest" }));
    },
    keydown(this: any, event: KeyboardEvent): void {
      if (event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;
      if (event.key === "Escape") { event.preventDefault(); this.close(); return; }
      if (event.key === "ArrowDown") { event.preventDefault(); this.move(1); return; }
      if (event.key === "ArrowUp") { event.preventDefault(); this.move(-1); return; }
      if (event.key === "Home" || event.key === "End") {
        const count = this.filtered().length;
        if (!count) return;
        event.preventDefault(); this.index = event.key === "Home" ? 0 : count - 1; this.move(0); return;
      }
      if (event.key === "Enter") { event.preventDefault(); this.choose(); }
    },
    choose(this: any, row?: JumpRow): void {
      const target = row ?? this.filtered()[this.index];
      if (!target) return;
      this._invoker = null;
      this.close();
      window.dispatchEvent(new CustomEvent("slirc:jump-pick", { detail: { row: target } }));
    },
    close(this: any): void {
      const invoker = this._invoker;
      this._invoker = null;
      this.query = "";
      this.index = 0;
      this.rows = [];
      if (this._dialog?.open) this._dialog.close();
      if (invoker?.isConnected) invoker.focus();
    },
  };
}

export interface ChannelSearchOpenDetail {
  conversationId: string;
  label: string;
  isNotes: boolean;
  hasLocal?: boolean;
  scope?: SearchScope;
  exhausted: boolean;
  search: (query: string, kind?: SearchKind | null) => Promise<SearchResult>;
  searchGlobal?: (query: string, kind?: SearchKind | null) => Promise<SearchResult>;
  previews?: (urls: string[]) => Promise<boolean>;
  loadOlder: () => Promise<LoadOlderResult>;
  /** Index past the 6-month / 50k cap on this device. */
  searchOlder?: () => void;
}

// Cmd+F (Ctrl+F off Apple) channel search palette over cached messages, Notes, and workspace-wide FTS5 search.
export function channelSearchDialogComponent(): Record<string, unknown> {
  return {
    conversationId: "",
    label: "",
    isNotes: false,
    hasLocal: true,
    scope: "local" as SearchScope,
    exhausted: false,
    query: "",
    kind: null as SearchKind | null,
    hasQuery: false,
    searching: false,
    loadingOlder: false,
    loadError: "",
    wrapNote: "",
    _wrapTimer: 0,
    _debounceTimer: 0,
    _resize: null as ResizeObserver | null,
    hits: [] as SearchHit[],
    total: 0,
    index: 0,
    _seq: 0,
    _dialog: null as HTMLDialogElement | null,
    _invoker: null as HTMLElement | null,
    _onOpen: null as ((event: Event) => void) | null,
    _searchFn: null as ((query: string, kind?: SearchKind | null) => Promise<SearchResult>) | null,
    _searchGlobalFn: null as ((query: string, kind?: SearchKind | null) => Promise<SearchResult>) | null,
    _loadOlderFn: null as (() => Promise<LoadOlderResult>) | null,
    _previewFn: null as ((urls: string[]) => Promise<boolean>) | null,
    _searchOlderFn: null as (() => void) | null,
    init(this: any): void {
      this._dialog = document.querySelector<HTMLDialogElement>("#channel-search-dialog");
      // The panel grows and shrinks with its content: the body height follows the inner block and CSS eases it.
      const body = this.$refs.body as HTMLElement | undefined;
      const inner = this.$refs.inner as HTMLElement | undefined;
      if (body && inner && typeof ResizeObserver !== "undefined") {
        this._resize = new ResizeObserver(() => { body.style.height = `${inner.offsetHeight}px`; });
        this._resize.observe(inner);
      }
      this._onOpen = (event: Event): void => {
        const detail = (event as CustomEvent<ChannelSearchOpenDetail>).detail;
        const requestedScope: SearchScope = detail.scope ?? (detail.hasLocal === false ? "all" : "local");
        // Pressing Cmd+Shift+F while open in local scope widens to All instead of closing.
        if (this._dialog?.open) {
          if (requestedScope === "all" && this.scope !== "all" && this._searchGlobalFn) {
            this.scope = "all";
            this.loadError = "";
            void this.runSearch();
            this.$refs.search?.focus();
            return;
          }
          this.close();
          return;
        }
        const active = document.activeElement as HTMLElement | null;
        this._invoker = active && active !== document.body && typeof active.focus === "function" ? active : null;
        this.conversationId = detail.conversationId;
        this.label = detail.label;
        this.isNotes = detail.isNotes;
        this.hasLocal = detail.hasLocal ?? true;
        this.scope = requestedScope;
        this.exhausted = detail.exhausted;
        this._searchFn = detail.search;
        this._searchGlobalFn = detail.searchGlobal ?? null;
        this._loadOlderFn = detail.loadOlder;
        this._previewFn = detail.previews ?? null;
        this._searchOlderFn = detail.searchOlder ?? null;
        this.query = "";
        this.kind = null;
        this.hasQuery = false;
        this.searching = false;
        this.loadingOlder = false;
        this.loadError = "";
        this.hits = [];
        this.total = 0;
        this.index = 0;
        this._seq += 1;
        void this.$nextTick(() => {
          if (this._dialog && !this._dialog.open) this._dialog.showModal();
          this.$refs.search?.focus();
        });
      };
      window.addEventListener("slirc:channel-search-open", this._onOpen);
    },
    destroy(this: any): void {
      this._resize?.disconnect();
      this._resize = null;
      clearTimeout(this._debounceTimer);
      clearTimeout(this._wrapTimer);
      if (this._onOpen) window.removeEventListener("slirc:channel-search-open", this._onOpen);
      this._onOpen = null;
      this._dialog = null;
      this._invoker = null;
      this._searchFn = null;
      this._searchGlobalFn = null;
      this._loadOlderFn = null;
    },
    placeholder(this: any): string {
      if (this.scope === "all") return "Search everywhere";
      return this.label ? `Search in ${this.label}` : "Search messages";
    },
    activeId(this: any): string | null {
      return this.hits[this.index] ? `channel-search-option-${this.index}` : null;
    },
    statusText(this: any): string {
      if (this.loadError) return this.loadError;
      if (this.wrapNote) return this.wrapNote;
      if (this.scope === "all") {
        if (this.searching && !this.hits.length) return "Searching…";
        if (this.hasQuery && this.total > 0) {
          return this.total > this.hits.length
            ? `Showing ${this.hits.length} of ${this.total} matches`
            : `${this.total} ${this.total === 1 ? "match" : "matches"}`;
        }
        return this.hasQuery ? "Across all channels and DMs" : "";
      }
      if (this.hasQuery && this.total > 0) {
        const count = this.total > this.hits.length
          ? `Showing ${this.hits.length} of ${this.total} matches`
          : `${this.total} ${this.total === 1 ? "match" : "matches"}`;
        return this.exhausted && !this.isNotes ? `${count} · Start of ${this.label}` : count;
      }
      if (!this.hasQuery) return "";
      if (this.isNotes) return "";
      if (this.exhausted) return `Start of ${this.label}`;
      return "Loaded messages only";
    },
    // Past the cap: extend the window, then search again with whatever has landed so far.
    searchOlder(this: any): void {
      this._searchOlderFn?.();
      if (this.hasQuery) void this.runSearch();
      this.$refs.search?.focus();
    },
    setScope(this: any, next: SearchScope): void {
      if (next === "local" && !this.hasLocal) return;
      if (this.scope === next) { this.$refs.search?.focus(); return; }
      clearTimeout(this._debounceTimer);
      this.scope = next;
      this.loadError = "";
      void this.runSearch();
      this.$refs.search?.focus();
    },
    toggleScope(this: any): void {
      this.setScope(this.scope === "all" ? "local" : "all");
    },
    widenToAll(this: any): void {
      if (this.scope === "all" || !this._searchGlobalFn) return;
      clearTimeout(this._debounceTimer);
      this.scope = "all";
      this.loadError = "";
      void this.runSearch();
      this.$refs.search?.focus();
    },
    toggleKind(this: any, kind: SearchKind): void {
      clearTimeout(this._debounceTimer);
      this.kind = this.kind === kind ? null : kind;
      this.loadError = "";
      void this.runSearch();
      this.$refs.search?.focus();
    },
    clear(this: any): void {
      clearTimeout(this._debounceTimer);
      this.query = "";
      this.loadError = "";
      void this.runSearch();
      this.$refs.search?.focus();
    },
    onInput(this: any, event: Event): void {
      const target = event.target;
      if (target instanceof HTMLInputElement) this.query = target.value;
      this.loadError = "";
      // Typing an explicit `in:` filter widens to workspace search automatically.
      if (this.scope === "local" && this._searchGlobalFn && parseGlobalSearchQuery(this.query).inFilter) {
        this.scope = "all";
      }
      clearTimeout(this._debounceTimer);
      if (this.scope === "all") {
        const parsed = parseGlobalSearchQuery(this.query);
        this.hasQuery = hasGlobalSearchCriteria(parsed) || !!this.kind;
        if (!this.hasQuery) {
          void this.runSearch();
          return;
        }
        this.searching = true;
        this._debounceTimer = setTimeout(() => { void this.runSearch(); }, 150) as unknown as number;
        return;
      }
      void this.runSearch();
    },
    async runSearch(this: any): Promise<void> {
      const seq = ++this._seq;
      const isGlobal = this.scope === "all";
      const parsed = isGlobal ? parseGlobalSearchQuery(this.query) : parseSearchQuery(this.query);
      this.hasQuery = (isGlobal ? hasGlobalSearchCriteria(parsed as ReturnType<typeof parseGlobalSearchQuery>) : hasSearchCriteria(parsed)) || !!this.kind;
      const fn = isGlobal ? this._searchGlobalFn : this._searchFn;
      if (!this.hasQuery || !fn) {
        this.hits = [];
        this.total = 0;
        this.index = 0;
        this.searching = false;
        return;
      }
      this.searching = true;
      this.loadError = "";
      try {
        const result = await fn(this.query, this.kind);
        if (seq !== this._seq || !this._dialog?.open) return;
        this.hits = result.hits;
        this.total = result.total;
        this.index = 0;
        void this.fillPreviews(seq);
      } catch {
        if (seq === this._seq && this._dialog?.open) {
          this.hits = [];
          this.total = 0;
          this.loadError = "Search failed. Try again.";
        }
      } finally {
        if (seq === this._seq) this.searching = false;
      }
    },
    // Link hits with no known preview ask the server once, then the list is searched again with the cards.
    async fillPreviews(this: any, seq: number): Promise<void> {
      if (!this._previewFn) return;
      const urls = this.hits.flatMap((hit: SearchHit) => hit.link && !hit.link.title ? [hit.link.url] : []);
      if (!urls.length || !(await this._previewFn(urls))) return;
      if (seq !== this._seq || !this._dialog?.open) return;
      const keep = this.index;
      await this.runSearch();
      this.index = Math.min(keep, Math.max(0, this.hits.length - 1));
    },
    async loadOlder(this: any): Promise<void> {
      if (this.isNotes || this.exhausted || this.loadingOlder || !this._loadOlderFn) return;
      const targetId = this.conversationId;
      this.loadingOlder = true;
      this.loadError = "";
      try {
        const result = await this._loadOlderFn();
        if (this.conversationId !== targetId || !this._dialog?.open) return;
        if (!result.hasMore) this.exhausted = true;
        if (this.hasQuery) await this.runSearch();
      } catch {
        if (this.conversationId === targetId) this.loadError = "Could not load older messages.";
      } finally {
        if (this.conversationId === targetId) { this.loadingOlder = false; this.$refs.search?.focus(); }
      }
    },
    move(this: any, step: number): void {
      const count = this.hits.length;
      if (!count) return;
      const next = (this.index + step + count) % count;
      if (step && count > 1 && ((step > 0 && next < this.index) || (step < 0 && next > this.index))) {
        this.wrapNote = step > 0 ? "Back to the first result" : "On to the last result";
        clearTimeout(this._wrapTimer);
        this._wrapTimer = setTimeout(() => { this.wrapNote = ""; }, 1600) as unknown as number;
      }
      this.index = next;
      void this.$nextTick(() => this.$refs.list?.querySelector('[role="option"][aria-selected="true"]')?.scrollIntoView({ block: "nearest" }));
    },
    keydown(this: any, event: KeyboardEvent): void {
      if (event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;
      if (event.key === "Escape") { event.preventDefault(); this.close(); return; }
      if (event.key === "ArrowDown") { event.preventDefault(); this.move(1); return; }
      if (event.key === "ArrowUp") { event.preventDefault(); this.move(-1); return; }
      if (event.key === "Home" || event.key === "End") {
        const count = this.hits.length;
        if (!count) return;
        event.preventDefault(); this.index = event.key === "Home" ? 0 : count - 1; this.move(0); return;
      }
      if (event.key === "Enter") { event.preventDefault(); this.choose(); }
    },
    choose(this: any, row?: SearchHit): void {
      const target = row ?? this.hits[this.index];
      if (!target) return;
      const conversationId = this.conversationId;
      this._invoker = null;
      this.close();
      window.dispatchEvent(new CustomEvent("slirc:channel-search-pick", {
        detail: {
          conversationId,
          focusId: target.focusId,
          channel: target.channel,
          isDirect: target.isDirect,
          directNick: target.directNick,
        },
      }));
    },
    close(this: any): void {
      const invoker = this._invoker;
      this._invoker = null;
      this._seq += 1;
      clearTimeout(this._debounceTimer);
      this.conversationId = "";
      this.label = "";
      this.isNotes = false;
      this.hasLocal = true;
      this.scope = "local";
      this.exhausted = false;
      this.query = "";
      this.kind = null;
      this.hasQuery = false;
      this.searching = false;
      this.loadingOlder = false;
      this.loadError = "";
      this.hits = [];
      this.total = 0;
      this.index = 0;
      this._searchFn = null;
      this._searchGlobalFn = null;
      this._loadOlderFn = null;
      this._previewFn = null;
      this._searchOlderFn = null;
      this.wrapNote = "";
      clearTimeout(this._wrapTimer);
      if (this._dialog?.open) this._dialog.close();
      if (invoker?.isConnected) invoker.focus();
    },
  };
}
