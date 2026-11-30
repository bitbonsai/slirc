// Admin > Groups: make, edit, suspend and delete channel groups, and manage the channels in one.
// The server owns every rule (admin only, public channels only, the name prefix, the channel cap);
// this holds the forms and shows the server's answer.

export interface AdminGroupChannel { channel: string; name: string; heading: string; link: string }
export interface AdminGroup { slug: string; name: string; description: string; repo: string; website: string; status: string; memberCount: number; githubLogin: string; githubId: string; requestedBy: string; iconUrl: string; iconUploaded: boolean; channels: AdminGroupChannel[] }

const WRITE = { credentials: "same-origin", headers: { "Content-Type": "application/json", "X-Slirc-Admin": "1" } } as const;

export function cleanAdminGroup(value: unknown): AdminGroup | null {
  const item = value as Partial<AdminGroup> | null;
  if (!item || typeof item.slug !== "string" || typeof item.name !== "string" || !Array.isArray(item.channels)) return null;
  return {
    slug: item.slug, name: item.name, description: String(item.description ?? ""), repo: String(item.repo ?? ""), website: String(item.website ?? ""),
    status: String(item.status ?? "active"), memberCount: Number(item.memberCount) || 0,
    githubLogin: String(item.githubLogin ?? ""), githubId: String(item.githubId ?? ""), requestedBy: String(item.requestedBy ?? ""), iconUrl: String(item.iconUrl ?? ""), iconUploaded: item.iconUploaded === true,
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

// What Approve offers for a group connected from GitHub; the server's defaults, in the same order.
export const APPROVE_CHANNELS = ["general", "feedback", "issues", "prs", "discussions"];

const ICON_TYPES: Record<string, string> = { svg: "image/svg+xml", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp" };
const ICON_MAX_BYTES = 1024 * 1024;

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
    name: "", slug: "", description: "", repo: "", website: "",
    // What the Groups page shows in place of the list: the form for a new group, or the group being edited.
    creating: false,
    editing: "",
    edit: { name: "", description: "", repo: "", website: "" },
    drafts: {} as Record<string, { heading: string; link: string }>,
    channelName: "",
    removeTarget: null as AdminGroup | null,
    // Delete or reject and also bar the repository and its GitHub account from connecting again.
    removeBlock: false,
    // The channels Approve makes, per pending group. All five start ticked.
    approvePick: {} as Record<string, string[]>,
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
    const body = { repo: local.repo.trim(), name: local.name.trim(), slug: local.slug.trim().toLowerCase(), description: local.description.trim(), website: local.website.trim() };
    // A repository is enough: the server reads the rest from GitHub. Without one, the two names are needed.
    if (!canCreate()) return Promise.resolve();
    return run("create", "Could not create the group.", async () => {
      try {
        apply(await request("/api/admin/groups", { ...WRITE, method: "POST", body: JSON.stringify(body) }, "Could not create the group."));
        local.name = ""; local.slug = ""; local.description = ""; local.repo = ""; local.website = "";
        local.creating = false;
      } finally {
        // A group whose channels only partly came up still exists: show it.
        await load();
      }
    });
  }

  const canCreate = (): boolean => !!local.repo.trim() || (!!local.name.trim() && !!local.slug.trim());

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
    local.edit = { name: group.name, description: group.description, repo: group.repo, website: group.website };
    syncDrafts(group);
    local.editing = group.slug;
  }

  function saveEdit(group: AdminGroup): Promise<void> {
    // The description is one line on the server, so line breaks typed in the box become spaces.
    const body = { name: local.edit.name.trim(), description: local.edit.description.replace(/\s+/g, " ").trim(), repo: local.edit.repo.trim(), website: local.edit.website.trim() };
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

  const picked = (group: AdminGroup): string[] => local.approvePick[group.slug] ?? [...APPROVE_CHANNELS];
  function togglePick(group: AdminGroup, name: string): void {
    const current = picked(group);
    local.approvePick = { ...local.approvePick, [group.slug]: current.includes(name) ? current.filter((item) => item !== name) : APPROVE_CHANNELS.filter((item) => item === name || current.includes(item)) };
  }

  function approve(group: AdminGroup): Promise<void> {
    const channels = picked(group);
    if (!channels.length) { local.error = "Pick at least one channel."; return Promise.resolve(); }
    return run(`approve:${group.slug}`, "Could not approve the group.", async () => {
      apply(await request(path(group, "/approve"), { ...WRITE, method: "POST", body: JSON.stringify({ channels }) }, "Could not approve the group."));
    });
  }

  // An admin's own icon for the group. The server checks the file again and keeps its own copy.
  function uploadIcon(group: AdminGroup, event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = "";
    if (!file) return Promise.resolve();
    const mime = file.type || ICON_TYPES[file.name.split(".").pop()?.toLowerCase() ?? ""] || "";
    if (!Object.values(ICON_TYPES).includes(mime)) { local.error = "Use an SVG, PNG, JPEG or WebP image."; return Promise.resolve(); }
    if (file.size > ICON_MAX_BYTES) { local.error = "The icon must be under 1 MB."; return Promise.resolve(); }
    return run(`icon:${group.slug}`, "Could not upload the icon.", async () => {
      const bytes = new Uint8Array(await file.arrayBuffer());
      let binary = "";
      for (let at = 0; at < bytes.length; at += 0x8000) binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
      apply(await request(path(group, "/icon"), { ...WRITE, method: "POST", body: JSON.stringify({ mime, data: btoa(binary) }) }, "Could not upload the icon."));
    });
  }

  // Read the repository's README from GitHub again, for the intro card in the group's #general.
  function refreshReadme(group: AdminGroup): Promise<void> {
    return run(`readme:${group.slug}`, "Could not refresh the README.", async () => {
      const body = await request(path(group, "/readme"), { ...WRITE, method: "POST", body: "{}" }, "Could not refresh the README.");
      apply(body);
      if (body?.found === false) local.error = `No README was found for ${group.name}, so #general shows no intro card.`;
      // A blank description or website may have been filled from the repository: show it.
      const now = local.list.find((item) => item.slug === group.slug);
      if (now && local.editing === group.slug) local.edit = { ...local.edit, description: local.edit.description || now.description, website: local.edit.website || now.website };
    });
  }

  // Back to the project's own icon, or the GitHub mark when it has none.
  function removeIcon(group: AdminGroup): Promise<void> {
    return run(`icon:${group.slug}`, "Could not remove the icon.", async () => {
      apply(await request(path(group, "/icon"), { ...WRITE, method: "DELETE" }, "Could not remove the icon."));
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
      try {
        await request(path(target), { ...WRITE, method: "DELETE", body: JSON.stringify({ block: local.removeBlock }) }, "Could not delete the group.");
      } catch (error) {
        // Deleting stops at the first channel that fails. The group is still here with what is
        // left, so show it as it now is, and let the sidebar drop the channels that did go.
        await load();
        local.removeTarget = local.list.find((item) => item.slug === target.slug) ?? null;
        refresh();
        throw error;
      }
      local.list = local.list.filter((item) => item.slug !== target.slug);
      if (local.editing === target.slug) local.editing = "";
      closeRemove();
      refresh();
    });
  }

  function reset(): void {
    epoch += 1; loads += 1; invoker = null;
    Object.assign(local, { list: [], loaded: false, error: "", busy: "", name: "", slug: "", description: "", repo: "", website: "", creating: false, editing: "", drafts: {}, channelName: "", removeTarget: null, removeBlock: false, approvePick: {} });
  }

  return Object.assign(local, { load, create, canCreate, view, crumb, openNew, back, openEdit, saveEdit, setStatus, approve, picked, togglePick, channelChoices: APPROVE_CHANNELS, uploadIcon, removeIcon, refreshReadme, addChannel, headingChanged, saveHeading, removeChannel, askRemove, closeRemove, confirmRemove, subtitle: adminGroupSubtitle, origin: adminGroupOrigin, reset });
}
