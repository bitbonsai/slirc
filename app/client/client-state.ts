import { type AccountScope, type Draft, type Message } from "@client/model.ts";
import { type AuthorizedConversation } from "@client/sync.ts";
import { type ReactionMap } from "@client/store.ts";
import { type EmbedMeta } from "@client/embed.ts";
import { type StagedMedia } from "@client/media-send.ts";
import { type ThreadGrant } from "@client/access.ts";
import { type PendingThread } from "@client/threads.ts";
import { DEV_CHANNEL } from "@client/protocol.ts";
import { type StickyNote } from "@client/reminder-notice.ts";
import { type AgentProfiles } from "@client/agent-roster.ts";
import { type WorkspaceChoice, type WorkspaceMark } from "@client/workspace-mark.ts";
import { readRailExpanded } from "@client/workspace-list.ts";
import { CALLS_OFF, type CallsConfig } from "../shared/calls.ts";
import { type CompanionLink } from "../shared/companions.ts";

export interface ChannelMember {
  nick: string;
  kind: string;
  role: string;
  machine: string | null;
  availability: string;
  badge: string;
}

export interface ChannelGroupInfo {
  slug: string;
  name: string;
  description: string;
  repo: string;

  iconUrl?: string;

  readmeVersion?: number;
  memberCount: number;
  channels: { channel: string; name: string; heading: string; link: string }[];

  canManage?: boolean;
}

export function createClientState(isDesktop: boolean, coarse: boolean) {
  return {
    phase: "loading",

    copiedAgentCommand: "",
    authenticated: false,
    booting: true,
    isDesktop,
    roomsOpen: !coarse,
    mobileNav: null as "home" | "dms" | "more" | null,
    note: "",

    searchIndex: { running: false, indexed: 0, percent: 0, capped: false },
    searchIndexMore: (() => {}) as () => void,

    stickies: [] as StickyNote[],
    error: "",
    me: "",
    account: "",
    isAdmin: false,

    navIndex: -1,
    navLength: 0,
    profileRoute: false,
    preferencesRoute: false,
    settingsRoute: false,
    channelsRoute: false,
    invitationsRoute: false,
    isFounder: false,

    hasPhone: false,
    phoneShortcutDismissed: false,

    installBanner: false,

    canSwitchWorkspace: false,

    workspace: { name: "", letter: "", color: "", logo: "" } as WorkspaceMark,

    workspaceDialog: false,
    workspaceChoices: [] as WorkspaceChoice[],

    railExpanded: readRailExpanded(),

    railMoving: false,

    workspaceUnread: {} as Record<string, number>,
    workspaceAddress: "",
    workspaceError: "",
    workspaceBusy: false,
    aboutLabel: "Slirc 2",

    iphoneAppUrl: "",

    helpers: [] as string[],

    calls: { ...CALLS_OFF } as CallsConfig,

    companions: [] as CompanionLink[],

    ircReset: { clients: false, bots: false },
    joinRoute: false,
    joinToken: "",

    peekRoom: "",

    peekGroup: null as { slug: string; name: string; description: string; repo: string; website: string; iconUrl: string; readmeVersion: number; preview: string | null; channels: { channel: string; name: string; heading: string; link: string }[] } | null,
    peekSignIn: false,

    peekPending: false,

    peekDraft: "",

    peekError: "",

    peekCancel: (() => {}) as () => void,

    oauthProviders: { github: false, google: false },

    signupOpen: false,
    admissionRoute: false,
    admissionToken: "",
    admissionSignIn: false,
    ircRoute: false,
    agentsRoute: false,
    adminRoute: false,
    channel: DEV_CHANNEL,
    direct: false,
    roomLabel: "",
    currentConversationId: null as string | null,
    activeThread: null as ThreadGrant | null,
    channels: [] as AuthorizedConversation[],
    threads: [] as ThreadGrant[],
    threadsOpen: false,
    threadParentOpen: "",
    collapsedThreadParents: [] as string[],
    draftsOpen: true,
    starredOpen: true,
    channelsOpen: true,
    dmsOpen: true,
    agentsOpen: true,
    peopleOpen: true,

    contactsOpen: false,
    starred: [] as string[],
    channelOrder: [] as string[],
    mutedRooms: [] as string[],
    channelDetails: [] as { channel: string; owner: string; visibility: string; topic: string; isGroup?: boolean; archived?: boolean }[],
    channelGroups: [] as ChannelGroupInfo[],

    githubConnect: false,

    collapsedGroups: [] as string[],
    drafts: [] as (Draft & { label: string })[],
    reactions: {} as ReactionMap,

    unread: {} as Record<string, number>,
    redactions: {} as Record<string, { state: string; operationId: string }>,
    threadBusy: "",
    pendingThread: null as PendingThread | null,
    threadCommandBusy: false,
    threadError: "",

    replyThreadRootId: "",

    replyThreadFaded: {} as Record<string, true>,
    replyThreadDraft: "",
    replyThreadFocused: false,
    replyThreadCaret: 0,
    replyThreadBroadcast: false,
    replyThreadError: "",
    replyThreadMedia: null as StagedMedia | null,
    replyThreadMediaBusy: false,
    replyThreadDragActive: false,
    directs: [] as { nick: string; channel: string }[],
    contacts: [] as string[],

    agentProfiles: {} as AgentProfiles,
    agentRequests: [] as { channel: string; messageId: string; state: "Queued" | "Working" }[],
    accountIds: {} as Record<string, string>,
    avatarVersions: {} as Record<string, number>,
    embeds: {} as Record<string, EmbedMeta>,
    directBusy: "",

    pendingDm: false,
    pendingDmVersion: 0,
    pendingDmState: "" as "" | "provisioning" | "failed",
    pendingDmError: "",
    capsNote: "",

    readyVersion: 0,
    transcriptLoading: false,
    sendEnabled: false,
    sendOwner: false,
    sendReason: "",
    sendError: "",
    draftNote: "",
    composer: "",
    editingMessageId: "",
    editAttachments: [] as string[],
    editServerId: "",
    editConversationId: "",
    editSavedText: "",
    editSavedRevision: null as string | null,

    slashOpen: false,
    mentionOpen: false,
    channelOpen: false,
    roomMembers: [] as string[],
    roomMemberRows: [] as ChannelMember[],
    roomPendingInvitations: [] as { email: string; status: string }[],
    roomMembersOwner: "",
    roomMembersPublic: false,
    roomMembersLoading: false,
    roomMembersError: "",
    openRooms: {} as Record<string, boolean>,

    defaultChannel: "",

    ircConnection: null as null | { host: string; port: number; tls: boolean; allowSelfSigned: boolean; local: boolean },
    media: null as null | StagedMedia,
    mediaBusy: false,

    mediaCompress: null as null | { name: string; objectUrl: string; percent: number },
    mediaError: "",
    dragActive: false,
    messages: [] as Message[],
    consent: {} as Record<string, boolean>,

  };
}
export type ClientState = ReturnType<typeof createClientState>;
export type ClientSession = {
  scope: () => AccountScope | null;
  key: () => string;
  stopped: () => boolean;
  signingOut: () => boolean;
};
