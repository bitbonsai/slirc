import { type ChannelGroupInfo, type ClientSession, type ClientState } from "@client/client-state.ts";

// Create-channel form. The page only collects input; provisioning stays on the server
// (`POST /api/channels` real Ergo membership + modes + metadata). After a 201 the socket is
// revalidated so the new room joins, then the room opens through the normal authorized path.
// The same page lists the channel groups: Join adds every channel of one to the sidebar (the
// server writes the memberships, the reconnect joins them in one comma-list JOIN), and Leave group
// parts them all.
const GROUP_WRITE = { credentials: "same-origin", headers: { "Content-Type": "application/json", "X-Slirc-Groups": "1" } } as const;

export function groupSubtitle(group: Pick<ChannelGroupInfo, "description" | "memberCount" | "channels">): string {
  const size = `${group.channels.length} ${group.channels.length === 1 ? "channel" : "channels"} · ${group.memberCount} ${group.memberCount === 1 ? "member" : "members"}`;
  return group.description ? `${group.description} · ${size}` : size;
}

export function createChannelsPage(reactive: <T extends object>(value: T) => T, { core, session, connect, openRoom, part = () => {}, browse = () => {} }: {
  core: Pick<ClientState, "authenticated" | "account" | "channels"> & Partial<Pick<ClientState, "channelGroups">>;
  // Opens this page, where the groups are listed.
  browse?: () => void;
  // Sends one PART for the channels a person just left, so this connection leaves them now.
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
    // Connect a GitHub repo: the trip to GitHub and what came of the last one.
    connectBusy: false,
    connectError: "",
    connectNote: "",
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
      // Re-read server access so the new room is authorized before we route to it.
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
    const fallback = join ? "Could not join the group." : "Could not leave the group.";
    try {
      const response = await fetch(`/api/groups/${encodeURIComponent(group.slug)}/${join ? "join" : "membership"}`, { ...GROUP_WRITE, method: join ? "POST" : "DELETE", body: "{}" });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error || fallback);
      if (!owner.current()) return;
      const channels = Array.isArray(result.channels) ? result.channels.filter((channel: unknown): channel is string => typeof channel === "string") : [];
      if (!join && channels.length) part(channels);
      // Re-read server access so the sidebar and the connection match the new memberships.
      await connect();
      if (join && owner.current() && channels[0]) openRoom(channels[0]);
    } catch (error) {
      if (owner.current()) local.groupError = error instanceof Error ? error.message : fallback;
    } finally { if (owner.current()) local.groupBusy = ""; }
  }

  // Connect a GitHub repo: the server makes a one-time state for this session and names the
  // GitHub page to open. The browser leaves for GitHub and comes back to this page.
  async function connectRepo(leave: (url: string) => void = (url) => location.assign(url)): Promise<void> {
    const owner = scope();
    if (!owner || local.connectBusy) return;
    local.connectBusy = true; local.connectError = ""; local.connectNote = "";
    try {
      const response = await fetch("/api/github/connect", { ...GROUP_WRITE, method: "POST", body: "{}" });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || typeof result.url !== "string" || !result.url.startsWith("https://github.com/login/oauth/authorize?")) throw new Error(result.error || "Could not start the connection.");
      if (owner.current()) leave(result.url);
    } catch (error) {
      if (owner.current()) { local.connectError = error instanceof Error ? error.message : "Could not start the connection."; local.connectBusy = false; }
    }
  }

  // Back from GitHub: the server kept what happened, and hands it over once.
  async function loadConnectResult(): Promise<void> {
    const owner = scope();
    if (!owner) return;
    try {
      const response = await fetch("/api/github/connect-result", { credentials: "same-origin", cache: "no-store" });
      const body = response.ok ? await response.json().catch(() => ({})) : {};
      if (!owner.current() || typeof body.result?.message !== "string") return;
      local.connectBusy = false;
      if (body.result.ok === true) { local.connectNote = body.result.message; local.connectError = ""; }
      else { local.connectError = body.result.message; local.connectNote = ""; }
    } catch { /* nothing to show */ }
  }

  // Arriving signed in from a group's public page: open the group if this person is in it, join it
  // when they pressed Join there before signing in, and otherwise show the list with its Join.
  function openGroup(slug: string, join: boolean): void {
    const group = (core.channelGroups ?? []).find((item) => item.slug === slug);
    if (!group) return;
    const mine = group.channels.find((channel) => core.channels.some((item) => item.wireTarget.toLowerCase() === channel.channel));
    if (mine) openRoom(mine.channel);
    else if (join) void changeGroup(group, true);
    else browse();
  }

  function reset(): void { epoch += 1; local.groupBusy = ""; local.groupError = ""; local.connectBusy = false; local.connectError = ""; local.connectNote = ""; local.newChannel = ""; local.channelVisibility = "secret"; local.channelBusy = false; local.channelError = ""; }

  return Object.assign(local, { createChannel, connectRepo, loadConnectResult, openGroup, groupJoined, groupSubtitle, joinGroup: (group: ChannelGroupInfo) => changeGroup(group, true), leaveGroup: (group: ChannelGroupInfo) => changeGroup(group, false), reset, destroy: reset });
}
