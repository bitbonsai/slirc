// The README intro card at the top of a group's #general. It is drawn by this client; nothing is
// posted to the channel, so IRC clients never see it. The card's body is HTML this instance's
// server built from the README (src/readme-render.ts: a fixed set of tags, every word escaped,
// https links only, no images), fetched from /api/groups/<slug>/readme on this same origin. The
// client never reads Markdown or a README's own text: it inserts that HTML and nothing else.
// Collapsed it shows the README's opening; Read more shows it all.
import { type ChannelGroupInfo, type ClientState } from "@client/client-state.ts";

type Loaded = { version: number; repo: string; html: string; preview: string; more: boolean };

// The group whose #general is on screen and has a README, or null. Threads, DMs, Notes and the
// group's other channels get no card.
export function readmeTarget(ui: Pick<ClientState, "channel" | "direct" | "activeThread" | "notesOpen" | "channelGroups">): { slug: string; version: number } | null {
  if (ui.direct || ui.activeThread || ui.notesOpen) return null;
  const channel = String(ui.channel ?? "").toLowerCase();
  for (const group of ui.channelGroups as ChannelGroupInfo[]) {
    if (!group.readmeVersion || !group.channels.some((item) => item.name === "general" && item.channel.toLowerCase() === channel)) continue;
    return { slug: group.slug, version: group.readmeVersion };
  }
  return null;
}

export function createReadmeCard(reactive: <T extends object>(value: T) => T, deps: {
  core: Pick<ClientState, "channel" | "direct" | "activeThread" | "notesOpen" | "channelGroups">;
  nextTick: (callback: () => void) => void;
  fetcher?: typeof fetch;
}) {
  const { core } = deps;
  const request = deps.fetcher ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
  const cache = new Map<string, Loaded>();
  const asked = new Set<string>();
  const EMPTY = { slug: "", repo: "", html: "", preview: "", more: false, open: false };
  const local = reactive({ ...EMPTY });

  // The card appearing, growing or shrinking must not move what the reader is looking at. One
  // element is watched across the change and the list is scrolled by however far it moved, which
  // is nothing when the browser already held it in place.
  function keepPlace(anchor: Element | null | undefined, change: () => void): void {
    const chat = typeof document === "undefined" ? null : document.getElementById("chat");
    const before = chat && anchor ? anchor.getBoundingClientRect().top : null;
    change();
    if (!chat || !anchor || before === null) return;
    deps.nextTick(() => {
      if (!anchor.isConnected) return;
      const moved = anchor.getBoundingClientRect().top - before;
      if (moved) chat.scrollTop += moved;
    });
  }
  const lastMessage = () => (typeof document === "undefined" ? null : document.getElementById("messages")?.lastElementChild);

  function show(slug: string, loaded: Loaded | null): void {
    if (local.slug === (loaded ? slug : "") && local.html === (loaded?.html ?? local.html)) return;
    keepPlace(lastMessage(), () => {
      Object.assign(local, loaded ? { slug, repo: loaded.repo, html: loaded.html, preview: loaded.preview, more: loaded.more, open: false } : EMPTY);
    });
  }

  // Runs whenever the open conversation or the groups change. A failed or empty answer simply
  // leaves no card; it is asked for once per version.
  function sync(): void {
    const target = readmeTarget(core);
    if (!target) { if (local.slug) show("", null); return; }
    const cached = cache.get(target.slug);
    if (cached?.version === target.version) { show(target.slug, cached); return; }
    if (local.slug && local.slug !== target.slug) show("", null);
    const key = `${target.slug}:${target.version}`;
    if (asked.has(key)) return;
    asked.add(key);
    void request(`/api/groups/${encodeURIComponent(target.slug)}/readme?v=${target.version}`, { credentials: "same-origin", headers: { Accept: "application/json" } })
      .then(async (response) => (response.ok ? await response.json() : null))
      .then((body) => {
        if (typeof body?.html !== "string" || !body.html || typeof body.preview !== "string" || typeof body.repo !== "string" || !/^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/.test(body.repo)) return;
        cache.set(target.slug, { version: target.version, repo: body.repo, html: body.html, preview: body.preview || body.html, more: body.more === true });
        const now = readmeTarget(core);
        if (now?.slug === target.slug && now.version === target.version) show(target.slug, cache.get(target.slug)!);
      })
      .catch(() => { /* no card */ });
  }

  // Read more and Show less. Focus stays on the button, which is the same element in both states.
  // While the card's top is on screen it stays put and the card grows or shrinks below it; once
  // the reader has scrolled past the top, the messages under the card are what stay put.
  function toggle(button?: Element | null): void {
    const card = button?.closest(".readme-card");
    const chat = typeof document === "undefined" ? null : document.getElementById("chat");
    const topVisible = !!card && !!chat && card.getBoundingClientRect().top >= chat.getBoundingClientRect().top - 1;
    keepPlace(topVisible ? card : card?.nextElementSibling ?? lastMessage(), () => { local.open = !local.open; });
  }

  return Object.assign(local, {
    sync, toggle,
    visible: () => !!local.slug && !!local.html,
    // The server's HTML for the state the card is in: the opening, or the whole README.
    shownHtml: () => (local.open ? local.html : local.preview),
    url: () => (local.repo ? `https://github.com/${local.repo}#readme` : ""),
    reset(): void { cache.clear(); asked.clear(); Object.assign(local, EMPTY); },
  });
}
