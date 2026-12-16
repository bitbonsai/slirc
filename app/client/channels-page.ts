import { type ChannelGroupInfo, type ClientSession, type ClientState } from "@client/client-state.ts";
import { inIosApp, inMacApp } from "@client/native-shell.ts";
import { type PickItem } from "@client/repo-picker.ts";

const GROUP_WRITE = { credentials: "same-origin", headers: { "Content-Type": "application/json", "X-Slirc-Groups": "1" } } as const;

export interface ManageChannel { name: string; channel: string; on: boolean; heading: string; link: string; defaultHeading: string; defaultLink: string; written: boolean }
export interface ManageGroup { slug: string; name: string; badge: boolean; channels: ManageChannel[] }

export function cleanManageGroup(value: unknown): ManageGroup | null {
  const item = value as Partial<ManageGroup> | null;
  if (!item || typeof item.slug !== "string" || typeof item.name !== "string" || !Array.isArray(item.channels)) return null;
  return {
    slug: item.slug, name: item.name, badge: item.badge === true,
    channels: item.channels.filter((row) => typeof row?.name === "string" && typeof row?.channel === "string").map((row) => ({
      name: row.name, channel: row.channel, on: row.on === true, heading: String(row.heading ?? ""), link: String(row.link ?? ""),
      defaultHeading: String(row.defaultHeading ?? ""), defaultLink: String(row.defaultLink ?? ""), written: row.written === true,
    })),
  };
}

export const badgeImage = (origin: string, slug: string) => `${origin}/api/groups/${slug}/badge`;
export function badgeSnippet(origin: string, slug: string, format: "markdown" | "html" = "markdown"): string {
  const page = `${origin}/#${slug}-general`;
  const image = badgeImage(origin, slug);
  return format === "html"
    ? `<a href="${page}"><img src="${image}" alt="Chat on Slirc"></a>`
    : `[![Chat on Slirc](${image})](${page})`;
}

const startDraft = (row: ManageChannel) => row.written ? { heading: row.heading, link: row.link } : { heading: "", link: "" };

export function groupSubtitle(group: Pick<ChannelGroupInfo, "description" | "memberCount" | "channels">): string {
  const size = `${group.channels.length} ${group.channels.length === 1 ? "channel" : "channels"} · ${group.memberCount} ${group.memberCount === 1 ? "member" : "members"}`;
  return group.description ? `${group.description} · ${size}` : size;
}

export function createChannelsPage(reactive: <T extends object>(value: T) => T, { core, session, connect, openRoom, part = () => {}, browse = () => {} }: {
  core: Pick<ClientState, "authenticated" | "account" | "channels"> & Partial<Pick<ClientState, "channelGroups">>;

  browse?: () => void;

  part?: (channels: string[]) => void;
  session: ClientSession;
  connect: () => Promise<void>;
  openRoom: (room: string) => void;
}) {
  let epoch = 0;
  const local = reactive({
    newChannel: "",
    channelVisibility: "secret" as "secret" | "workspace",
    channelBusy: false,
    channelError: "",
    groupBusy: "",
    groupError: "",

    connectBusy: false,
    connectError: "",
    connectNote: "",

    inApp: inMacApp() || inIosApp(),

    connectPick: [] as PickItem[],

    connectLoading: "",

    connectInstall: "",

    connectSlug: "",
    connectRepoName: "",
    connectLive: false,
    connectBadge: false,

    manage: null as ManageGroup | null,
    manageBusy: "",
    manageError: "",
    addChannelGroup: null as { slug: string; name: string } | null,
    newGroupChannel: "",
    addChannelBusy: false,
    addChannelError: "",
    headingsOpen: false,
    drafts: {} as Record<string, { heading: string; link: string }>,
  });

  function scope() {
    const current = session.scope();
    if (!current || !core.authenticated || current.account !== core.account || session.stopped() || session.signingOut()) return null;
    const key = session.key(), revision = epoch;
    return {
      current: () => epoch === revision && session.key() === key && session.scope()?.account === current.account
        && core.authenticated && core.account === current.account && !session.stopped() && !session.signingOut(),
    };
  }

  async function createChannel(): Promise<void> {
    const owner = scope();
    if (!owner || local.channelBusy || !local.newChannel.trim()) return;
    local.channelBusy = true; local.channelError = "";
    try {
      const response = await fetch("/api/channels", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: local.newChannel.trim(), visibility: local.channelVisibility }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error || "Could not create channel.");
      if (!owner.current()) return;
      local.newChannel = "";

      await connect();
      if (!owner.current() || typeof result.channel !== "string") return;
      openRoom(result.channel);
    } catch (error) {
      if (owner.current()) local.channelError = error instanceof Error ? error.message : "Could not create channel.";
    } finally { if (owner.current()) local.channelBusy = false; }
  }

  function groupJoined(group: ChannelGroupInfo): boolean {
    return group.channels.some((channel) => core.channels.some((item) => item.wireTarget.toLowerCase() === channel.channel));
  }

  async function changeGroup(group: ChannelGroupInfo, join: boolean): Promise<void> {
    const owner = scope();
    if (!owner || local.groupBusy) return;
    local.groupBusy = group.slug; local.groupError = "";
    const fallback = join ? "Could not join the project." : "Could not leave the project.";
    try {
      const response = await fetch(`/api/groups/${encodeURIComponent(group.slug)}/${join ? "join" : "membership"}`, { ...GROUP_WRITE, method: join ? "POST" : "DELETE", body: "{}" });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error || fallback);
      if (!owner.current()) return;
      const channels = Array.isArray(result.channels) ? result.channels.filter((channel: unknown): channel is string => typeof channel === "string") : [];
      if (!join && channels.length) part(channels);

      await connect();

      const general = `#${group.slug}-general`;
      if (join && owner.current() && channels[0]) openRoom(channels.includes(general) ? general : channels[0]);
    } catch (error) {
      if (owner.current()) local.groupError = error instanceof Error ? error.message : fallback;
    } finally { if (owner.current()) local.groupBusy = ""; }
  }

  async function manageRequest(url: string, init: RequestInit, fallback: string): Promise<ManageGroup> {
    const response = await fetch(url, init);
    const result = await response.json().catch(() => ({}));
    const group = response.ok ? cleanManageGroup(result.group) : null;
    if (!group) throw new Error(result.error || fallback);
    return group;
  }

  async function openManage(group: ChannelGroupInfo): Promise<void> {
    const owner = scope();
    if (!owner || local.manageBusy) return;
    local.manageBusy = "open"; local.manageError = ""; local.headingsOpen = false;
    try {
      const manage = await manageRequest(`/api/groups/${encodeURIComponent(group.slug)}/manage`, { credentials: "same-origin", cache: "no-store" }, "Could not open the project.");
      if (owner.current()) local.manage = manage;
    } catch (error) {
      if (owner.current()) local.groupError = error instanceof Error ? error.message : "Could not open the project.";
    } finally { if (owner.current()) local.manageBusy = ""; }
  }

  function closeManage(): void { local.manage = null; local.manageError = ""; local.headingsOpen = false; local.drafts = {}; }

  function openAddChannel(group: { slug: string; name: string }): void {
    local.addChannelGroup = { slug: group.slug, name: group.name };
    local.newGroupChannel = "";
    local.addChannelError = "";
    local.addChannelBusy = false;
  }

  function closeAddChannel(): void {
    if (local.addChannelBusy) return;
    local.addChannelGroup = null;
    local.newGroupChannel = "";
    local.addChannelError = "";
  }

  async function addGroupChannel(): Promise<void> {
    const owner = scope();
    const group = local.addChannelGroup;
    const name = local.newGroupChannel.trim().replace(/^#+/, "").toLowerCase();
    if (!owner || !group || local.addChannelBusy || !name) return;
    local.addChannelBusy = true; local.addChannelError = "";
    try {
      const path = `/api/groups/${encodeURIComponent(group.slug)}/channels/${encodeURIComponent(name)}`;
      const next = await manageRequest(path, { ...GROUP_WRITE, method: "PUT", body: JSON.stringify({ on: true }) }, "Could not add the channel.");
      if (!owner.current()) return;
      if (local.manage?.slug === group.slug) local.manage = next;
      local.addChannelGroup = null;
      local.newGroupChannel = "";
      await connect();
      if (owner.current()) openRoom(`#${group.slug}-${name}`);
    } catch (error) {
      if (owner.current()) local.addChannelError = error instanceof Error ? error.message : "Could not add the channel.";
    } finally { if (owner.current()) local.addChannelBusy = false; }
  }

  async function toggleChannel(row: ManageChannel): Promise<void> {
    const owner = scope();
    const group = local.manage;
    if (!owner || !group || local.manageBusy) return;
    local.manageBusy = row.name; local.manageError = ""; local.headingsOpen = false;
    try {
      const path = `/api/groups/${encodeURIComponent(group.slug)}/channels/${encodeURIComponent(row.name)}`;
      const next = await manageRequest(path, { ...GROUP_WRITE, method: "PUT", body: JSON.stringify({ on: !row.on }) }, "Could not change the channel.");
      if (!owner.current()) return;
      local.manage = next;

      await connect();
    } catch (error) {
      if (owner.current()) local.manageError = error instanceof Error ? error.message : "Could not change the channel.";
    } finally { if (owner.current()) local.manageBusy = ""; }
  }

  function openHeadings(): void {
    if (!local.manage) return;
    local.drafts = Object.fromEntries(local.manage.channels.filter((row) => row.on).map((row) => [row.name, startDraft(row)]));
    local.manageError = ""; local.headingsOpen = true;
  }

  async function saveHeadings(): Promise<void> {
    const owner = scope();
    const group = local.manage;
    if (!owner || !group || local.manageBusy) return;
    local.manageBusy = "headings"; local.manageError = "";
    try {
      let next = group;
      for (const row of group.channels.filter((item) => item.on)) {
        const draft = local.drafts[row.name];
        const start = startDraft(row);
        if (!draft || (draft.heading.trim() === start.heading && draft.link.trim() === start.link)) continue;
        const path = `/api/groups/${encodeURIComponent(group.slug)}/channels/${encodeURIComponent(row.name)}`;
        next = await manageRequest(path, { ...GROUP_WRITE, method: "PATCH", body: JSON.stringify({ heading: draft.heading.trim(), link: draft.link.trim() }) }, "Could not save the heading.");
        if (!owner.current()) return;
        local.manage = next;
      }
      local.headingsOpen = false;
      await connect();
    } catch (error) {
      if (owner.current()) local.manageError = error instanceof Error ? error.message : "Could not save the heading.";
    } finally { if (owner.current()) local.manageBusy = ""; }
  }

  async function connectRepo(leave: (url: string) => void = (url) => location.assign(url)): Promise<void> {
    const owner = scope();
    if (!owner || local.connectBusy) return;
    local.connectBusy = true; local.connectError = ""; local.connectNote = ""; local.connectSlug = ""; local.connectLive = false; local.connectBadge = false;
    try {
      const response = await fetch("/api/github/connect", { ...GROUP_WRITE, method: "POST", body: "{}" });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || typeof result.url !== "string" || !result.url.startsWith("https://github.com/login/oauth/authorize?")) throw new Error(result.error || "Could not start the connection.");
      if (owner.current()) leave(result.url);
    } catch (error) {
      if (owner.current()) { local.connectError = error instanceof Error ? error.message : "Could not start the connection."; local.connectBusy = false; }
    }
  }

  async function loadConnectResult(wait: (ms: number) => Promise<void> = (ms) => new Promise((done) => setTimeout(done, ms))): Promise<void> {
    const owner = scope();
    if (!owner) return;
    try {
      for (let tries = 0; tries < 150; tries++) {
        const response = await fetch("/api/github/connect-result", { credentials: "same-origin", cache: "no-store" });
        const body = response.ok ? await response.json().catch(() => ({})) : {};
        if (!owner.current()) return;
        if (body.pending === true) {
          local.connectBusy = true; local.connectLoading = "Loading your repositories from GitHub…";
          await wait(1000);
          if (!owner.current()) return;
          continue;
        }
        local.connectLoading = "";
        if (typeof body.result?.message !== "string") { local.connectBusy = false; return; }
        local.connectBusy = false;
        showConnect(body.result);
        return;
      }
      local.connectLoading = ""; local.connectBusy = false;
      local.connectError = "GitHub is taking too long. Press Connect a GitHub repo again.";
    } catch { if (owner.current()) { local.connectLoading = ""; local.connectBusy = false; } }
  }

  function showConnect(result: { ok?: unknown; message: string; slug?: unknown; repo?: unknown; live?: unknown; badge?: unknown; pick?: unknown; install?: unknown }): void {
    local.connectPick = Array.isArray(result.pick) ? result.pick.filter((item): item is PickItem => typeof item?.fullName === "string" && typeof item?.name === "string") : [];
    local.connectInstall = typeof result.install === "string" && result.install.startsWith("https://github.com/") ? result.install : "";
    local.connectSlug = result.ok === true && typeof result.slug === "string" ? result.slug : "";
    local.connectRepoName = local.connectSlug && typeof result.repo === "string" ? result.repo : local.connectSlug;
    local.connectLive = !!local.connectSlug && result.live === true;
    local.connectBadge = local.connectLive && result.badge === true;
    if (result.ok === true) { local.connectNote = result.message; local.connectError = ""; }
    else if (local.connectPick.length) { local.connectNote = result.message; local.connectError = ""; }
    else { local.connectError = result.message; local.connectNote = ""; }
  }

  function openLive(): void { if (local.connectSlug) openRoom(`#${local.connectSlug}-general`); }

  async function pickRepo(repo: string): Promise<void> {
    const owner = scope();
    if (!owner || local.connectBusy) return;
    local.connectBusy = true; local.connectError = ""; local.connectLoading = `Connecting ${repo}…`;
    try {
      const response = await fetch("/api/github/connect/pick", { ...GROUP_WRITE, method: "POST", body: JSON.stringify({ repo }) });
      const body = await response.json().catch(() => ({}));
      if (!response.ok || typeof body.result?.message !== "string") throw new Error(body.error || "Could not connect the repository.");
      if (!owner.current()) return;

      if (body.result.ok !== true) { local.connectError = body.result.message; return; }
      showConnect(body.result);
      await connect();
    } catch (error) {
      if (owner.current()) local.connectError = error instanceof Error ? error.message : "Could not connect the repository.";
    } finally { if (owner.current()) { local.connectBusy = false; local.connectLoading = ""; } }
  }

  function openGroup(slug: string, join: boolean): void {
    const group = (core.channelGroups ?? []).find((item) => item.slug === slug);
    if (!group) return;
    const mine = group.channels.find((channel) => core.channels.some((item) => item.wireTarget.toLowerCase() === channel.channel));
    if (mine) openRoom(mine.channel);
    else if (join) void changeGroup(group, true);
    else browse();
  }

  function reset(): void { epoch += 1; closeManage(); local.addChannelGroup = null; local.newGroupChannel = ""; local.addChannelBusy = false; local.addChannelError = ""; local.manageBusy = ""; local.groupBusy = ""; local.groupError = ""; local.connectBusy = false; local.connectError = ""; local.connectNote = ""; local.connectPick = []; local.connectLoading = ""; local.connectInstall = ""; local.connectSlug = ""; local.connectRepoName = ""; local.connectLive = false; local.connectBadge = false; local.newChannel = ""; local.channelVisibility = "secret"; local.channelBusy = false; local.channelError = ""; }

  return Object.assign(local, { createChannel, connectRepo, loadConnectResult, pickRepo, openLive, openGroup, groupJoined, groupSubtitle, joinGroup: (group: ChannelGroupInfo) => changeGroup(group, true), leaveGroup: (group: ChannelGroupInfo) => changeGroup(group, false), openManage, closeManage, openAddChannel, closeAddChannel, addGroupChannel, toggleChannel, openHeadings, saveHeadings, reset, destroy: reset });
}
