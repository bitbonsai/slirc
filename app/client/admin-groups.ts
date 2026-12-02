// Admin > Groups: suspend, export or delete a group a maintainer connected from GitHub. Groups come only from the GitHub App, and the maintainer runs the
// channels (channels-page.ts). The server owns every rule; this shows the server's answer.
import { badgeImage, badgeSnippet } from "@client/channels-page.ts";

export interface AdminGroupChannel { channel: string; name: string; heading: string; link: string }
export interface AdminGroup { slug: string; name: string; description: string; repo: string; website: string; status: string; memberCount: number; githubLogin: string; githubId: string; requestedBy: string; iconUrl: string; channels: AdminGroupChannel[] }

const WRITE = { credentials: "same-origin", headers: { "Content-Type": "application/json", "X-Slirc-Admin": "1" } } as const;

export function cleanAdminGroup(value: unknown): AdminGroup | null {
  const item = value as Partial<AdminGroup> | null;
  if (!item || typeof item.slug !== "string" || typeof item.name !== "string" || !Array.isArray(item.channels)) return null;
  return {
    slug: item.slug, name: item.name, description: String(item.description ?? ""), repo: String(item.repo ?? ""), website: String(item.website ?? ""),
    status: String(item.status ?? "active"), memberCount: Number(item.memberCount) || 0,
    githubLogin: String(item.githubLogin ?? ""), githubId: String(item.githubId ?? ""), requestedBy: String(item.requestedBy ?? ""), iconUrl: String(item.iconUrl ?? ""),
    channels: item.channels.filter((channel) => typeof channel?.channel === "string")
      .map((channel) => ({ channel: channel.channel, name: String(channel.name ?? ""), heading: String(channel.heading ?? ""), link: String(channel.link ?? "") })),
  };
}

export function adminGroupSubtitle(group: AdminGroup): string {
  const channels = `${group.channels.length} ${group.channels.length === 1 ? "channel" : "channels"}`;
  const members = `${group.memberCount} ${group.memberCount === 1 ? "member" : "members"}`;
  return [group.status === "active" ? "" : group.status === "suspended" ? "Suspended" : "Not live", group.repo, group.status === "pending" ? "" : channels, group.status === "pending" ? "" : members].filter(Boolean).join(" · ");
}

// Who connected the project: prefer their Slirc nick for the row; GitHub login is the fallback when
// we only know the GitHub side. The numeric GitHub id stays on the record for block/delete, not here.
export function adminGroupConnectedNick(group: AdminGroup): string {
  return group.requestedBy || group.githubLogin || "";
}

export function createAdminGroups(reactive: <T extends object>(value: T) => T, { request, refresh }: {
  request: (url: string, init: RequestInit, fallback: string) => Promise<any>;
  // Re-reads this admin's own access, so their sidebar and headings follow the change.
  refresh: () => void;
}) {
  let epoch = 0;
  let loads = 0;
  let invoker: HTMLElement | null = null;
  const local = reactive({
    list: [] as AdminGroup[],
    loaded: false,
    error: "",
    busy: "",
    removeTarget: null as AdminGroup | null,
    // Delete or reject and also bar the repository and its GitHub account from connecting again.
    removeBlock: false,
    // Slug whose README badge Markdown was just copied from the project row.
    badgeCopied: "",
  });

  const failed = (error: unknown, fallback: string) => { local.error = error instanceof Error ? error.message : fallback; };
  const path = (group: { slug: string }, rest = "") => `/api/admin/groups/${encodeURIComponent(group.slug)}${rest}`;

  // Every write answers with the group as it now is.
  function apply(body: any): void {
    const group = cleanAdminGroup(body?.group);
    if (!group) return;
    local.list = local.list.some((item) => item.slug === group.slug) ? local.list.map((item) => item.slug === group.slug ? group : item) : [...local.list, group];
    refresh();
  }

  async function run(busy: string, fallback: string, work: () => Promise<void>): Promise<void> {
    if (local.busy) return;
    const revision = epoch;
    local.busy = busy; local.error = "";
    try { await work(); } catch (error) { if (revision === epoch) failed(error, fallback); } finally { if (revision === epoch) local.busy = ""; }
  }

  async function load(): Promise<void> {
    const revision = ++loads;
    try {
      const body = await request("/api/admin/groups", { credentials: "same-origin", cache: "no-store" }, "Could not load projects.");
      if (revision !== loads) return;
      local.list = (Array.isArray(body.groups) ? body.groups : []).map(cleanAdminGroup).filter((group: AdminGroup | null): group is AdminGroup => group !== null);
      local.loaded = true; local.error = "";
    } catch (error) {
      if (revision === loads) failed(error, "Could not load projects.");
    }
  }

  function setStatus(group: AdminGroup): Promise<void> {
    const status = group.status === "active" ? "suspended" : "active";
    return run(`status:${group.slug}`, "Could not change the project.", async () => {
      apply(await request(path(group), { ...WRITE, method: "PATCH", body: JSON.stringify({ status }) }, "Could not change the project."));
    });
  }

  // Read the repository's README from GitHub again, for the intro card in the group's #general.
  function refreshReadme(group: AdminGroup): Promise<void> {
    return run(`readme:${group.slug}`, "Could not refresh the README.", async () => {
      const body = await request(path(group, "/readme"), { ...WRITE, method: "POST", body: "{}" }, "Could not refresh the README.");
      apply(body);
      if (body?.found === false) local.error = `No README was found for ${group.name}, so #general shows no intro card.`;
    });
  }

  function badgeSrc(group: AdminGroup): string {
    return badgeImage(location.origin, group.slug);
  }

  function badgePage(group: AdminGroup): string {
    return `${location.origin}/#${group.slug}-general`;
  }

  async function copyBadge(group: AdminGroup): Promise<void> {
    try {
      await navigator.clipboard.writeText(badgeSnippet(location.origin, group.slug));
      local.badgeCopied = group.slug;
      setTimeout(() => { if (local.badgeCopied === group.slug) local.badgeCopied = ""; }, 2000);
    } catch { /* the row still shows the badge image to open */ }
  }

  function askRemove(group: AdminGroup, button: HTMLElement): void {
    invoker = button; local.error = ""; local.removeBlock = false; local.removeTarget = group;
  }

  function closeRemove(): void {
    local.removeTarget = null;
    void Promise.resolve().then(() => { if (invoker?.isConnected) invoker.focus(); invoker = null; });
  }

  function confirmRemove(): Promise<void> {
    const target = local.removeTarget;
    if (!target) return Promise.resolve();
    return run(`delete:${target.slug}`, "Could not delete the project.", async () => {
      try {
        await request(path(target), { ...WRITE, method: "DELETE", body: JSON.stringify({ block: local.removeBlock }) }, "Could not delete the project.");
      } catch (error) {
        // Deleting stops at the first channel that fails. The group is still here with what is
        // left, so show it as it now is, and let the sidebar drop the channels that did go.
        await load();
        local.removeTarget = local.list.find((item) => item.slug === target.slug) ?? null;
        refresh();
        throw error;
      }
      local.list = local.list.filter((item) => item.slug !== target.slug);
      closeRemove();
      refresh();
    });
  }

  function reset(): void {
    epoch += 1; loads += 1; invoker = null;
    Object.assign(local, { list: [], loaded: false, error: "", busy: "", removeTarget: null, removeBlock: false, badgeCopied: "" });
  }

  return Object.assign(local, {
    load, setStatus, refreshReadme, badgeSrc, badgePage, copyBadge, askRemove, closeRemove, confirmRemove,
    subtitle: adminGroupSubtitle, connectedNick: adminGroupConnectedNick, reset,
  });
}
