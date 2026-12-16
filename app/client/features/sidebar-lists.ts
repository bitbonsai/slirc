import { conversationId, foldIdentifier } from "@client/model.ts";
import type { AuthorizedConversation } from "@client/sync.ts";
import { excludeStarred } from "@client/presentation.ts";
import { orderChannels } from "@client/channel-order.ts";
import { agentHeader, agentLabel, agentNavRows, isAgentNick } from "@client/agent-roster.ts";
import type { createConversationMenu } from "@client/conversation-menu.ts";
import type { RuntimeState } from "@client/core/runtime-state.ts";
import type { ChannelGroupInfo, ClientState } from "@client/client-state.ts";

export interface SidebarListsDeps {
  state: Pick<RuntimeState, "authorized" | "scope">;
  ui: Pick<ClientState, "account" | "activeThread" | "agentProfiles" | "channel" | "channelDetails" | "channelGroups" | "channelOrder" | "collapsedGroups" | "channels" | "direct" | "directs" | "mutedRooms" | "openRooms" | "pendingDmVersion" | "roomLabel" | "starred"> & { avatarStatusLabel: (nick: string) => string };
  pendingDirectRows: () => { nick: string; channel: string; conversationId: string; pending: true }[];
  applyUnreadChrome: () => void;
  menus: () => ReturnType<typeof createConversationMenu>;
}

export function createSidebarLists(deps: SidebarListsDeps) {
  const { state: rs, ui, pendingDirectRows, applyUnreadChrome, menus } = deps;

  function dmPeerNick(channel: string): string | undefined {
    return (ui.directs as { channel?: string; nick?: string }[]).find((entry) => foldIdentifier(entry.channel ?? "") === foldIdentifier(channel))?.nick;
  }

  function conversationIdForDm(channel: string): string {
    return rs.authorized.find((entry) => entry.kind === "dm" && foldIdentifier(entry.wireTarget) === foldIdentifier(channel))?.conversationId ?? "";
  }

  function isGroupRoom(wireTarget: string): boolean {
    return ui.channelDetails.some((detail: { channel: string; isGroup?: boolean }) => detail.channel === wireTarget && detail.isGroup === true);
  }

  // /auth/me channelDetails, not from the channel name.
  function groupList(): AuthorizedConversation[] {
    return excludeStarred(ui.channels.filter((item: AuthorizedConversation) => isGroupRoom(item.wireTarget)), ui.starred, (item: AuthorizedConversation) => item.conversationId);
  }

  function roomLabelFor(wireTarget: string): string {
    const detail = ui.channelDetails.find((entry: { channel: string; topic?: string; isGroup?: boolean }) => entry.channel === wireTarget);
    if (detail?.isGroup && detail.topic) return detail.topic;
    return wireTarget.replace(/^#/, "");
  }

  function groupChannel(wireTarget: string): { group: ChannelGroupInfo; name: string; heading: string; link: string } | null {
    const folded = foldIdentifier(wireTarget);
    for (const group of ui.channelGroups as ChannelGroupInfo[]) {
      const channel = group.channels.find((entry) => foldIdentifier(entry.channel) === folded);
      if (channel) return { group, name: channel.name, heading: channel.heading, link: channel.link };
    }
    return null;
  }

  function groupSections(): { slug: string; name: string; iconUrl: string; open: boolean; rows: { conversationId: string; wireTarget: string; label: string }[] }[] {
    return (ui.channelGroups as ChannelGroupInfo[]).map((group) => {
      const joined = group.channels.flatMap((channel) => {
        const item = ui.channels.find((entry: AuthorizedConversation) => foldIdentifier(entry.wireTarget) === foldIdentifier(channel.channel));
        return item ? [{ conversationId: item.conversationId, wireTarget: item.wireTarget, label: channel.name }] : [];
      });
      return { slug: group.slug, name: group.name, iconUrl: groupIconUrl(group), open: !ui.collapsedGroups.includes(group.slug), rows: excludeStarred(joined, ui.starred, (row) => row.conversationId) };
    }).filter((section) => section.rows.length > 0);
  }

  function groupIconUrl(group: { iconUrl?: unknown } | null | undefined): string {
    const url = typeof group?.iconUrl === "string" ? group.iconUrl : "";
    return /^\/api\/groups\/[a-z0-9-]+\/icon(\?v=\d+)?$/.test(url) ? url : "";
  }

  function toggleGroup(slug: string): void {
    ui.collapsedGroups = ui.collapsedGroups.includes(slug) ? ui.collapsedGroups.filter((entry: string) => entry !== slug) : [...ui.collapsedGroups, slug];
  }

  function channelHeading(): { heading: string; link: string; label: string; mark: "github" | "group" | "external"; iconUrl: string } {
    const found = ui.direct || ui.activeThread ? null : groupChannel(String(ui.channel ?? ""));
    const link = found?.link ?? "";
    const iconUrl = found ? groupIconUrl(found.group) : "";
    const mark = /^https:\/\/github\.com(\/|$)/i.test(link) ? "github" : iconUrl ? "group" : "external";
    return { heading: found?.heading ?? "", link, label: link.replace(/^https:\/\/(?:www\.)?/, ""), mark, iconUrl: mark === "group" ? iconUrl : "" };
  }

  function channelList(): AuthorizedConversation[] {
    return orderChannels(
      excludeStarred(ui.channels.filter((item: AuthorizedConversation) => !isGroupRoom(item.wireTarget) && !groupChannel(item.wireTarget)), ui.starred, (item: AuthorizedConversation) => item.conversationId),
      ui.channelOrder,
      (item: AuthorizedConversation) => item.conversationId,
    );
  }

  function saveChannelOrder(ids: readonly string[]): void {
    if (!rs.scope) return;
    const key = `slirc2-channel-order:${rs.scope.accountId}`;
    try { if (ids.length) localStorage.setItem(key, JSON.stringify(ids)); else localStorage.removeItem(key); } catch { }
  }

  function directList(): any[] {
    void ui.pendingDmVersion;
    const people = ui.directs.filter((item: { nick: string }) => !isAgentNick(ui.agentProfiles, item.nick));
    return [...pendingDirectRows(), ...excludeStarred(people, ui.starred, (item: any) => conversationIdForDm(item.channel))];
  }

  function agentList(): { nick: string; label: string; channel: string }[] {
    return agentNavRows(ui.agentProfiles, ui.directs, String(ui.account ?? ""), (channel) => ui.starred.includes(conversationIdForDm(channel)));
  }

  function agentDirectHeader(): { title: string; subtitle: string } | null {
    if (!ui.direct || ui.activeThread) return null;
    const nick = String(ui.channel ?? "");
    return isAgentNick(ui.agentProfiles, nick) ? agentHeader(ui.agentProfiles, nick) : null;
  }

  function headerTitle(): string {
    const label = agentDirectHeader()?.title || ui.roomLabel || String(ui.channel ?? "").replace(/^#/, "");

    const channelRoom = !ui.direct && !ui.activeThread && label === ui.channel;
    return channelRoom ? label.replace(/^#/, "") : label;
  }

  function headerSubtitle(): string {
    return agentDirectHeader()?.subtitle ?? (activeChannelArchived() ? "Archived · read only" : channelHeading().heading);
  }

  function activeChannelArchived(): boolean {
    if (ui.direct || ui.activeThread) return false;
    const channel = foldIdentifier(String(ui.channel ?? ""));
    return ui.channelDetails.some((detail: { channel: string; archived?: boolean }) => detail.archived === true && foldIdentifier(detail.channel) === channel);
  }

  function headerTooltip(): string {
    if (!ui.direct) return "";
    const agent = agentDirectHeader();
    const presence = ui.avatarStatusLabel(String(ui.channel ?? ""));
    return [agent ? agent.title : String(ui.channel ?? ""), agent?.subtitle, presence].filter(Boolean).join(" · ");
  }

  function starredItems(): { conversationId: string; kind: "room" | "dm"; wireTarget: string; label: string; nick?: string }[] {
    return ui.starred.flatMap((conversationId: string) => {
      const item = rs.authorized.find((entry) => entry.conversationId === conversationId);
      if (!item || (item.kind !== "room" && item.kind !== "dm")) return [];
      const direct = item.kind === "dm" ? ui.directs.find((entry: any) => foldIdentifier(entry.channel) === foldIdentifier(item.wireTarget)) : null;
      if (item.kind === "dm" && !direct) return [];
      return [{ conversationId, kind: item.kind, wireTarget: item.wireTarget, label: direct ? agentLabel(ui.agentProfiles, direct.nick) : roomLabelFor(item.wireTarget), nick: direct?.nick }];
    });
  }

  function toggleStar(conversationId: string): void {
    const next = ui.starred.includes(conversationId) ? ui.starred.filter((id: string) => id !== conversationId) : [...ui.starred, conversationId];
    ui.starred = next;
    menus().starMenuId = ""; menus().navMenu = null; menus().copyFlyout = null;
    if (!rs.scope) return;
    const key = `slirc2-starred:${rs.scope.accountId}`;
    try { if (next.length) localStorage.setItem(key, JSON.stringify(next)); else localStorage.removeItem(key); } catch { }
  }

  function toggleMute(target: string): void {
    ui.mutedRooms = ui.mutedRooms.includes(target) ? ui.mutedRooms.filter((room: string) => room !== target) : [...ui.mutedRooms, target];
    if (!rs.scope) return;
    try { localStorage.setItem(`slirc2-muted:${rs.scope.accountId}`, JSON.stringify(ui.mutedRooms)); } catch { }
    applyUnreadChrome();
  }

  function isOpenRoom(room: string): boolean {
    const detail = ui.channelDetails.find((entry: { channel: string; visibility?: string }) => entry.channel === room);
    if (detail) return detail.visibility === "workspace";
    return ui.openRooms[room] === true;
  }

  return { dmPeerNick, conversationIdForDm, isGroupRoom, groupList, roomLabelFor, groupChannel, groupSections, groupIconUrl, toggleGroup, channelHeading, channelList, saveChannelOrder, directList, agentList, headerTitle, headerSubtitle, activeChannelArchived, headerTooltip, starredItems, toggleStar, toggleMute, isOpenRoom };
}
