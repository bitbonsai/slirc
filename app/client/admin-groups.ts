// Admin > Groups: make, edit, suspend and delete channel groups, and manage the channels in one.
// The server owns every rule (admin only, public channels only, the name prefix, the channel cap);
// this holds the forms and shows the server's answer.

export interface AdminGroupChannel { channel: string; name: string; heading: string; link: string }
export interface AdminGroup { slug: string; name: string; description: string; repo: string; status: string; memberCount: number; githubLogin: string; githubId: string; requestedBy: string; iconUrl: string; channels: AdminGroupChannel[] }

const WRITE = { credentials: "same-origin", headers: { "Content-Type": "application/json", "X-Slirc-Admin": "1" } } as const;

export function cleanAdminGroup(value: unknown): AdminGroup | null {
  const item = value as Partial<AdminGroup> | null;
  if (!item || typeof item.slug !== "string" || typeof item.name !== "string" || !Array.isArray(item.channels)) return null;
  return {
    slug: item.slug, name: item.name, description: String(item.description ?? ""), repo: String(item.repo ?? ""),
    status: String(item.status ?? "active"), memberCount: Number(item.memberCount) || 0,
    githubLogin: String(item.githubLogin ?? ""), githubId: String(item.githubId ?? ""), requestedBy: String(item.requestedBy ?? ""), iconUrl: String(item.iconUrl ?? ""),
    channels: item.channels.filter((channel) => typeof channel?.channel === "string")
      .map((channel) => ({ channel: channel.channel, name: String(channel.name ?? ""), heading: String(channel.heading ?? ""), link: String(channel.link ?? "") })),
  };
}

export function adminGroupSubtitle(group: AdminGroup): string {
  const channels = `${group.channels.length} ${group.channels.length === 1 ? "channel" : "channels"}`;
  const members = `${group.memberCount} ${group.memberCount === 1 ? "member" : "members"}`;
  return [group.status === "active" ? "" : group.status === "suspended" ? "Suspended" : "Waiting for approval", group.repo, group.status === "pending" ? "" : channels, group.status === "pending" ? "" : members].filter(Boolean).join(" · ");
}

// Who proved they administer the repository on GitHub. An export of the group goes to them only.
export function adminGroupOrigin(group: AdminGroup): string {
  if (!group.githubId) return "";
  return `Connected by ${group.githubLogin || "a GitHub account"} on GitHub (id ${group.githubId})${group.requestedBy ? `, as ${group.requestedBy} here` : ""}`;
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
    channelLimit: 8,
    name: "", slug: "", description: "", repo: "",
    // What the Groups page shows in place of the list: the form for a new group, or the group being edited.
    creating: false,
    editing: "",
    edit: { name: "", description: "", repo: "" },
    drafts: {} as Record<string, { heading: string; link: string }>,
    channelName: "",
    removeTarget: null as AdminGroup | null,
    // Delete or reject and also bar the repository and its GitHub account from connecting again.
    removeBlock: false,
  });

  const failed = (error: unknown, fallback: string) => { local.error = error instanceof Error ? error.message : fallback; };
  const path = (group: { slug: string }, rest = "") => `/api/admin/groups/${encodeURIComponent(group.slug)}${rest}`;
  const channelPath = (group: AdminGroup, channel: AdminGroupChannel) => path(group, `/channels/${encodeURIComponent(channel.channel.replace(/^#/, ""))}`);

  function syncDrafts(group: AdminGroup): void {
    local.drafts = Object.fromEntries(group.channels.map((channel) => [channel.channel, { heading: channel.heading, link: channel.link }]));
  }

  // Every write answers with the group as it now is.
  function apply(body: any): void {
    const group = cleanAdminGroup(body?.group);
    if (!group) return;
    local.list = local.list.some((item) => item.slug === group.slug) ? local.list.map((item) => item.slug === group.slug ? group : item) : [...local.list, group];
    if (local.editing === group.slug) syncDrafts(group);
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
      const body = await request("/api/admin/groups", { credentials: "same-origin", cache: "no-store" }, "Could not load groups.");
      if (revision !== loads) return;
      local.list = (Array.isArray(body.groups) ? body.groups : []).map(cleanAdminGroup).filter((group: AdminGroup | null): group is AdminGroup => group !== null);
      if (Number.isInteger(body.channelLimit)) local.channelLimit = body.channelLimit;
      local.loaded = true; local.error = "";
    } catch (error) {
      if (revision === loads) failed(error, "Could not load groups.");
    }
  }

  function create(): Promise<void> {
    const body = { name: local.name.trim(), slug: local.slug.trim().toLowerCase(), description: local.description.trim(), repo: local.repo.trim() };
    if (!body.name || !body.slug) return Promise.resolve();
    return run("create", "Could not create the group.", async () => {
      try {
        apply(await request("/api/admin/groups", { ...WRITE, method: "POST", body: JSON.stringify(body) }, "Could not create the group."));
        local.name = ""; local.slug = ""; local.description = ""; local.repo = "";
        local.creating = false;
      } finally {
        // A group whose channels only partly came up still exists: show it.
        await load();
      }
    });
  }

  const view = (): string => local.creating ? "new" : local.editing;
  function crumb(): string {
    return local.creating ? "New group" : local.list.find((group) => group.slug === local.editing)?.name ?? "";
  }

  function openNew(): void {
    local.error = ""; local.editing = ""; local.creating = true;
  }

  function back(): void {
    local.error = ""; local.channelName = ""; local.creating = false; local.editing = "";
  }

  function openEdit(group: AdminGroup): void {
    local.error = ""; local.channelName = ""; local.creating = false;
    local.edit = { name: group.name, description: group.description, repo: group.repo };
    syncDrafts(group);
    local.editing = group.slug;
  }

  function saveEdit(group: AdminGroup): Promise<void> {
    const body = { name: local.edit.name.trim(), description: local.edit.description.trim(), repo: local.edit.repo.trim() };
    return run(`edit:${group.slug}`, "Could not save the group.", async () => {
      apply(await request(path(group), { ...WRITE, method: "PATCH", body: JSON.stringify(body) }, "Could not save the group."));
      local.editing = "";
    });
  }

  function setStatus(group: AdminGroup): Promise<void> {
    const status = group.status === "active" ? "suspended" : "active";
    return run(`status:${group.slug}`, "Could not change the group.", async () => {
      apply(await request(path(group), { ...WRITE, method: "PATCH", body: JSON.stringify({ status }) }, "Could not change the group."));
    });
  }

  function approve(group: AdminGroup): Promise<void> {
    return run(`approve:${group.slug}`, "Could not approve the group.", async () => {
      apply(await request(path(group, "/approve"), { ...WRITE, method: "POST", body: "{}" }, "Could not approve the group."));
    });
  }

  // Look the project's favicon up again. The server keeps its own copy; none found is not an error.
  function refreshIcon(group: AdminGroup): Promise<void> {
    return run(`icon:${group.slug}`, "Could not refresh the icon.", async () => {
      const body = await request(path(group, "/icon"), { ...WRITE, method: "POST", body: "{}" }, "Could not refresh the icon.");
      apply(body);
      if (body?.found === false) local.error = `No icon was found for ${group.name}. It shows the GitHub mark.`;
    });
  }

  function addChannel(group: AdminGroup): Promise<void> {
    const name = local.channelName.trim();
    if (!name) return Promise.resolve();
    return run(`add:${group.slug}`, "Could not add the channel.", async () => {
      apply(await request(path(group, "/channels"), { ...WRITE, method: "POST", body: JSON.stringify({ name }) }, "Could not add the channel."));
      local.channelName = "";
    });
  }

  // Unchanged text is not sent, so a default heading stays a default and follows the repository.
  function headingChanged(channel: AdminGroupChannel): boolean {
    const draft = local.drafts[channel.channel];
    return !!draft && (draft.heading.trim() !== channel.heading || draft.link.trim() !== channel.link);
  }

  function saveHeading(group: AdminGroup, channel: AdminGroupChannel): Promise<void> {
    const draft = local.drafts[channel.channel];
    if (!draft || !headingChanged(channel)) return Promise.resolve();
    return run(`heading:${channel.channel}`, "Could not save the heading.", async () => {
      apply(await request(channelPath(group, channel), { ...WRITE, method: "PATCH", body: JSON.stringify({ heading: draft.heading.trim(), link: draft.link.trim() }) }, "Could not save the heading."));
    });
  }

  function removeChannel(group: AdminGroup, channel: AdminGroupChannel): Promise<void> {
    return run(`remove:${channel.channel}`, "Could not remove the channel.", async () => {
      apply(await request(channelPath(group, channel), { ...WRITE, method: "DELETE" }, "Could not remove the channel."));
    });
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
    return run(`delete:${target.slug}`, "Could not delete the group.", async () => {
      await request(path(target), { ...WRITE, method: "DELETE", body: JSON.stringify({ block: local.removeBlock }) }, "Could not delete the group.");
      local.list = local.list.filter((item) => item.slug !== target.slug);
      if (local.editing === target.slug) local.editing = "";
      closeRemove();
      refresh();
    });
  }

  function reset(): void {
    epoch += 1; loads += 1; invoker = null;
    Object.assign(local, { list: [], loaded: false, error: "", busy: "", name: "", slug: "", description: "", repo: "", creating: false, editing: "", drafts: {}, channelName: "", removeTarget: null, removeBlock: false });
  }

  return Object.assign(local, { load, create, view, crumb, openNew, back, openEdit, saveEdit, setStatus, approve, refreshIcon, addChannel, headingChanged, saveHeading, removeChannel, askRemove, closeRemove, confirmRemove, subtitle: adminGroupSubtitle, origin: adminGroupOrigin, reset });
}
