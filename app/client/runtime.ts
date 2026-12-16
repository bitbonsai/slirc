// Account/session, authorization, navigation and durable message operations.
// Feature controllers below own transient UI state and DOM lifecycle.
import { createEmojiPicker } from "@client/emoji-picker.ts";
import { emojiText, emojiTextSegments } from "@client/emoji.ts";
import { createTranscript } from "@client/transcript.ts";
import { createPeekView } from "@client/peek.ts";
import { createReadmeCard } from "@client/readme-card.ts";
import { createGiphyPicker } from "@client/giphy-picker.ts";
import { createDevicePairing } from "@client/device-pairing.ts";
import { createSignIn } from "@client/sign-in.ts";
import { createPhoneOffer, dismissPhoneShortcut, phoneShortcutDismissed } from "@client/phone-offer.ts";
import { dismissInstallBanner, installBannerVisible, installEnv } from "@client/install-banner.ts";
import { createIphoneApp } from "@client/iphone-app.ts";
import { animateListHeight, RAIL_MOTION, filterWorkspaces, railWorkspaces, workspaceActivity, installWorkspaceKeys, savedWorkspaceCount, workspaceMark, workspaceRows, type WorkspaceFilter } from "@client/workspace-mark.ts";
import { readRailExpanded, savedWorkspaces, takeCarriedWorkspaces, workspaceLink, writeRailExpanded } from "@client/workspace-list.ts";
import { createWorkspaceIcon } from "@client/workspace-icon.ts";
import { aboutLabel, canSwitchWorkspace, exposeWorkspaceDialog, inIosApp, inMacApp, openWorkspace, openWorkspaceLink, shellListsWorkspaces, shellVersion, showShellNotification, shellWorkspaces, signedOut, switchWorkspace as switchShellWorkspace } from "@client/native-shell.ts";
import { createQrScanner } from "@client/qr-scanner.ts";
import { phoneLayout, watchLayout } from "@client/layout.ts";
import { conversationId, foldIdentifier, scopeKey, type AccountScope, type Draft, type Message, type Operation } from "@client/model.ts";
import { inviteToken, mentionToken } from "@client/mentions.ts";
import { ClientDatabase } from "@client/db.ts";
import { type IrcMessage } from "@client/irc.ts";
import { buildMarkReadCommand, createSyncEngine, type AuthorizedConversation, type SyncEngine } from "@client/sync.ts";
import { SendRefusedError, createOutbox, type Outbox, type OutboxTransport } from "@client/outbox.ts";
import { badgeText, sidebarUnreadTotal, createConversationProjection, createUnreadProjection, firstReadMarker, newestServerTime, shouldMarkRead, type ConversationProjection, type UnreadProjection } from "@client/store.ts";
import { createNavigation, messageLinkLabel, parseRoute, sharedDmScreen, type HistoryAdapter, type Screen } from "@client/navigation.ts";
import { createReplyThreadList, type ReplyThreadItem } from "@client/reply-thread-list.ts";
import { actionBody, channelLinks, closeUnclosedCodeFence, displaySegments, embedImageUrl, isActionText, youtubeId } from "@client/render.ts";

import { collapsesOlderGiphy, isOlderGiphy, messageBodyText, removeInlineMedia, splitInlineMedia, type InlineMedia } from "@client/media.ts";
import { kickNotice, parseKick, parseSlash, slashCommand, slashSelection, type SlashCommand, unknownCommandMessage } from "@client/commands.ts";
import { helpInsert, type HelpTopic } from "@client/help.ts";
import { createMediaSender, draftPhotos, pastedImages, type StagedMedia } from "@client/media-send.ts";
import { canCompressVideo, compressVideo, loadVideoEncoder } from "@client/video-compress.ts";
import { DEFAULT_REACTIONS, animatePhoneScreen, avatarUrl, canAdminEditBotMessage, canDeleteMessage, canEditMessage, draftNavigationItems, excludeStarred, fenceHtml, formatThreadTime, formatTime, historyAvailability, isGiphyUrl, lucideIcon, mountUrl, phoneScreenDirection, reactionChips, reactionTooltip, rememberAvatarVersions, routeFromMount, signInNext, starredIdsFromStorage, visibleDraftNavigationItems } from "@client/presentation.ts";
import { commandPaletteStyle, createPopupOpener, giphyPanelStyle, placeMenuUnder, placePlusMenu } from "@client/popups.ts";
import { hideActiveTooltip } from "@client/tooltips.ts";
import { SIGN_IN_REASON, cachedDirectIsAuthorized, clientAccess, contactsWithoutDirects, defaultConversationIdFor, recoveryTargets, requiresLogoutConfirmation, type AccessGrant, type ThreadGrant, wireTargetForOperation } from "@client/access.ts";
import { DEV_CHANNEL, RelayBridge, bytesToBase64, randomId, reactionTagMessage, saslToken, serializeOperation, validateMultiline, validateText } from "@client/protocol.ts";
import { formatPairCode, normalizePairCode, pairRequestSummary, validSignInEmail } from "@client/pairing.ts";
import { adminDeletesOverIrc, enqueueThreadContext, expandedThreadParent, nestedThreads, pendingThreadFallbackText, threadAnnouncementDisplayText, threadForRoot, threadOperationId, threadGrantFromResponse, threadRootTextDiffers, threadSourceUrl, threadTitleFromText, threadsUnderParent, toggleCollapsedParent, type NestedThreads } from "@client/threads.ts";
import { broadcastParent, buildReplyIndex, replyThreadReplies, replyThreadRoot, replyThreadSummary, type ReplyThreadSummary } from "@client/reply-threads.ts";
import { Composer, queuedTextFor } from "@client/drafts.ts";
import { createProfilePage } from "@client/profile-page.ts";
import { createFounderWelcome, drainFounderWelcome, type WelcomeFeed, type WelcomeJob, type WelcomeOperation, type WelcomeOutcome } from "@client/founder-welcome.ts";
import { createSettingsPage } from "@client/settings-page.ts";
import { HELPER_NICKS, UPDATES_NICK } from "../shared/service-bots.ts";
import { createChannelsPage } from "@client/channels-page.ts";
import { createChannelDrag, orderChannels } from "@client/channel-order.ts";
import { createRailDrag, orderWorkspaces } from "@client/workspace-order.ts";
import { createNewConversation } from "@client/new-conversation.ts";
import { createPolls, pollPrefill } from "@client/polls.ts";
import { createJobCards, isBotRow } from "@client/job-cards.ts";
import { createAddPrompts, mentionedHelpers, mentionedPeople } from "@client/add-prompts.ts";
import { createInvitationsPage } from "@client/invitations-page.ts";
import { createBulkInvite } from "@client/bulk-invite.ts";
import { createInvitationAccept } from "@client/invitation-accept.ts";
import { createAdmissionFounder, createAdmissionScreen } from "@client/admission.ts";
import { createIrcPage, normalizeIrcConnection } from "@client/irc-page.ts";
import { createAgentsPage, stashConnectToken } from "@client/agents-page.ts";
import { agentOfflineCard, agentOfflineFolded, createAgentBackToast, type AgentOfflineCard } from "@client/agent-offline.ts";
import { githubCardSuperseded, githubEventCard } from "@client/github-card.ts";
import { createAdminPage } from "@client/admin-page.ts";
import { isApplePlatform, isJumpShortcut, isWorkspacesShortcut, jumpRows, type JumpRow } from "@client/jump.ts";
import { embedMetaFromResponse, type EmbedMeta } from "@client/embed.ts";
import { isChannelSearchShortcut, searchConversation, type SearchKind } from "@client/search.ts";
import { recallStep, sentTexts, type Recall } from "@client/composer-history.ts";
import { createTypingIndicators, typingAccount, typingLine } from "@client/typing.ts";
import { createConversationMenu } from "@client/conversation-menu.ts";
import { createChannelSettings } from "@client/channel-settings.ts";
import { createDirectDelete } from "@client/direct-delete.ts";
import { createPeopleCard } from "@client/people-card.ts";
import { createSafety } from "@client/safety.ts";
import { createPresence } from "@client/presence.ts";
import { createMediaView } from "@client/media-view.ts";
import { createCallPanel, openCallWindow } from "@client/call-panel.ts";
import { isCallStale, parseCallMessage } from "../shared/calls.ts";
import { createMembersPanel, memberResponseApplies, membersPanelVisible } from "@client/members-panel.ts";
import { createMessageActions } from "@client/message-actions.ts";
import { createMessageView } from "@client/message-view.ts";
import { createComposerEditor } from "@client/composer-editor.ts";
import { createLinkActions } from "@client/link-actions.ts";
import { createClientState, type ClientSession, type ClientState } from "@client/client-state.ts";
import { createView } from "@client/view.ts";
import { LINK_MISSING } from "@client/core/routing.ts";
import { createRuntimeState } from "@client/core/runtime-state.ts";
import { createSession } from "@client/core/session.ts";
import { createAccountReset } from "@client/core/account-reset.ts";
import { createBoot } from "@client/core/boot.ts";
import { createWindowEvents } from "@client/core/window-events.ts";
import { createWorkspaceDialog } from "@client/features/workspace-dialog.ts";
import { createReactions } from "@client/features/reactions.ts";
import { createIrcResetNotes } from "@client/features/irc-reset-notes.ts";
import { createAgentNotices } from "@client/features/agent-notices.ts";
import { createRouting } from "@client/core/routing.ts";
import { createRoomMembers } from "@client/features/room-members.ts";
import { createConnection } from "@client/core/connection.ts";
import { createComposerSend } from "@client/features/composer-send.ts";
import { createOutboxSync } from "@client/core/outbox-sync.ts";
import { createWelcomeDrain } from "@client/features/welcome-drain.ts";
import { createSlashCommands } from "@client/features/slash-commands.ts";
import { createMessageEdit } from "@client/features/message-edit.ts";
import { createReplyThreadActions } from "@client/features/reply-thread-actions.ts";
import { createSearch } from "@client/features/search.ts";
import { createMediaUpload } from "@client/features/media-upload.ts";
import { createDrafts } from "@client/features/drafts.ts";
import { createAgentDraft } from "@client/features/agent-draft.ts";
import { createSidebarLists } from "@client/features/sidebar-lists.ts";
import { createDirectMessages } from "@client/features/direct-messages.ts";
import { createUnread } from "@client/features/unread.ts";
import { agentFor, agentHeader, agentLabel, agentMention, agentNavRows, applyAgentUpdate, forgetAgent, isAgentNick, mergeAgents } from "@client/agent-roster.ts";
import { createReminderNotice, remindResult } from "@client/reminder-notice.ts";
import { createAutoRefresh, loadedBuild } from "@client/auto-refresh.ts";
import { CONNECTION_ERROR, createConnectionNotice } from "@client/connection-notice.ts";
import { createConnectingDim } from "@client/connecting-dim.ts";
import { cachedEmbeds, rememberEmbed } from "@client/embed-cache.ts";
import { installDialogKeys } from "@client/dialog-keys.ts";
import { edgeSwipeWanted, installEdgeSwipe } from "@client/edge-swipe.ts";


function socketUrl(): string {
  const scheme = location.protocol === "http:" ? "ws:" : "wss:";
  return `${scheme}//${location.host}/irc`;
}

// The shared state plus what the runtime adds onto it: the view value, the controllers it assigns
// and the actions the templates call. Declared fields are typed; the rest stay open until each
// action gets a type of its own.
type RuntimeUi = ClientState & {
  view: ReturnType<typeof createView>;
  activeChannelArchived(): boolean;
  openWorkspaces(): void;
  avatarStatusLabel(nick: string): string;
  nick?: string;
  [key: string]: any;
};

export function createClient(Alpine: any) {
  const rs = createRuntimeState();
  // A workspace list carried from another workspace's dialog, before the router reads the fragment.
  takeCarriedWorkspaces();
  const instance = location.origin;
  const url = socketUrl();
  const root = document.documentElement;
  const lifecycle = new AbortController();
  // The dev server sets `slirc_phone=1` for ?phone=1; honor it on HTTPS too so the approved local
  // origin can show the phone layout. The client route is dev-gated, so this cannot leak to prod.
  const COARSE = matchMedia("(pointer: coarse)").matches || document.cookie.includes("slirc_phone=1");
  const isDesktop = !phoneLayout();

  // The latest connect run, so a live event can wait for it instead of superseding it mid-flight.

  const history: HistoryAdapter = {
    // navigation.ts routes are app-root; the client page lives at the root.
    push: (routeUrl, state) => window.history.pushState(state, "", mountUrl(routeUrl)),
    replace: (routeUrl, state) => window.history.replaceState(state, "", mountUrl(routeUrl)),
    back: () => window.history.back(),
    forward: () => window.history.forward(),
  };
  const nav = createNavigation({ origin: instance, history });
  // A labelled link to a message here opens it in place instead of the link menu.
  const openMessageLink = (href: string) => {
    const screen = parseRoute(href, instance);
    if (!screen) return;
    rs.navIntent += 1;
    nav.open(screen);
  };
  const ui: RuntimeUi = Alpine.reactive(createClientState(isDesktop, COARSE));
  ui.view = createView(ui);
  // The THREADS group in the sidebar: reply threads this person started or replied to.
  const SIDEBAR_SECTIONS_KEY = "slirc2-sidebar-sections";
  const SIDEBAR_SECTIONS = ["draftsOpen", "starredOpen", "channelsOpen", "dmsOpen", "agentsOpen", "peopleOpen", "contactsOpen"] as const;
  function restoreSidebarSections(): void {
    try {
      const saved = JSON.parse(localStorage.getItem(SIDEBAR_SECTIONS_KEY) || "{}");
      for (const key of SIDEBAR_SECTIONS) if (typeof saved[key] === "boolean") ui[key] = saved[key];
      if (typeof saved.threadsOpen === "boolean") replyThreads.listOpen = saved.threadsOpen;
      if (Array.isArray(saved.collapsedGroups)) ui.collapsedGroups = saved.collapsedGroups.filter((slug: unknown): slug is string => typeof slug === "string");
    } catch { /* defaults stay */ }
  }
  function saveSidebarSections(): void {
    const value: Record<string, boolean | string[]> = { threadsOpen: replyThreads.listOpen, collapsedGroups: ui.collapsedGroups };
    for (const key of SIDEBAR_SECTIONS) value[key] = ui[key];
    try { localStorage.setItem(SIDEBAR_SECTIONS_KEY, JSON.stringify(value)); } catch { /* private mode: sections reset on reload */ }
  }
  const replyThreads = createReplyThreadList(Alpine.reactive, {
    db: () => rs.db,
    conversationFor: (channel) => {
      const item = rs.authorized.find((entry) => entry.kind !== "thread" && foldIdentifier(entry.wireTarget) === foldIdentifier(channel));
      if (!item) return null;
      if (item.kind === "dm") {
        const nick = ui.directs.find((direct: { channel: string }) => foldIdentifier(direct.channel) === foldIdentifier(channel))?.nick;
        return nick ? { conversationId: item.conversationId, label: nick, nick } : null;
      }
      return { conversationId: item.conversationId, label: isGroupRoom(item.wireTarget) ? roomLabelFor(item.wireTarget) : `#${roomLabelFor(item.wireTarget)}` };
    },
    openRootId: () => ui.replyThreadRootId,
    show: (entry) => showReplyThread(entry),
    linkTitle: (url) => ui.embeds[url]?.title || (rs.scope ? cachedEmbeds(rs.scope.accountId)[url]?.title : undefined),
  });
  ui.installBanner = installBannerVisible(installEnv(window as never));
  ui.canSwitchWorkspace = canSwitchWorkspace(window as never);
  ui.workspace = workspaceMark(location.host, location.origin, document.querySelector<HTMLMetaElement>('meta[name="slirc-workspace-icon"]')?.content || "");
  const iphoneApp = createIphoneApp(ui, window);
  function resolveChannelMention(channel: string): string | null {
    const folded = foldIdentifier(channel);
    const exact = (ui.channels as { wireTarget?: string }[]).find((item) => foldIdentifier(item.wireTarget ?? "") === folded);
    if (exact?.wireTarget) return exact.wireTarget.toLowerCase();
    // Inside a project channel (or its thread), `#feedback` resolves to `#<slug>-feedback`
    // when no top-level `#feedback` exists and the reader has that project channel.
    const active = ui.direct ? "" : currentParentWire() || String(ui.channel ?? "");
    const group = active ? groupChannel(active)?.group : undefined;
    if (!group) return null;
    const shortName = foldIdentifier(channel.replace(/^#/, ""));
    const member = group.channels.find((entry) => foldIdentifier(entry.name) === shortName);
    if (!member) return null;
    const joined = (ui.channels as { wireTarget?: string }[]).find((item) => foldIdentifier(item.wireTarget ?? "") === foldIdentifier(member.channel));
    return joined?.wireTarget ? joined.wireTarget.toLowerCase() : null;
  }
  function shownSegments(text: string) {
    return displaySegments(threadAnnouncementDisplayText(text, instance), (part) => channelLinks(emojiTextSegments(part, emoji.custom), resolveChannelMention, instance), (href) => messageLinkLabel(href, instance, dmPeerNick));
  }
  // About names the client build from /api/version, and the app's own version inside the iOS shell.
  ui.aboutLabel = aboutLabel("", shellVersion(window as never));
  void fetch("/api/version", { cache: "no-store" }).then((response) => response.json())
    .then((body) => { ui.aboutLabel = aboutLabel(String(body?.version ?? ""), shellVersion(window as never)); })
    .catch(() => {});
  const { unreadCount, unreadSum, homeDot, threadsUnread, dmsDot, applyUnreadChrome, conversationOnScreen, scheduleMarkRead, cancelMarkRead, applyServerMarker, seedReadMarker } = createUnread({ state: rs, ui, isGroupRoom: (...args) => isGroupRoom(...args), wireSend: (...args) => wireSend(...args), transcript: () => transcript });
  const { dmPeerIds, provisioning, peerAccountIdFor, pendingIdForNick, pendingDirectRows, contactList, isLocallyEnqueueable, ensurePendingDirect, restorePendingDirects, retryPendingDirect, provisionDirect, openDirect } = createDirectMessages({ state: rs, ui, nav, connect: (...args) => connect(...args), openProfile: (...args) => openProfile(...args), refreshDrafts: (...args) => refreshDrafts(...args) });
  const { dmPeerNick, conversationIdForDm, isGroupRoom, groupList, roomLabelFor, groupChannel, groupSections, groupIconUrl, toggleGroup, channelHeading, channelList, saveChannelOrder, directList, agentList, headerTitle, headerSubtitle, activeChannelArchived, headerTooltip, starredItems, toggleStar, toggleMute, isOpenRoom } = createSidebarLists({ state: rs, ui, pendingDirectRows, applyUnreadChrome, menus: () => menus });
  const { refreshDrafts, updateDraftNavigation, draftWriter, draftsList, clearDraftFocus, focusLoadedDraft, openDraft, deleteDraft } = createDrafts({ state: rs, ui, nextTick: (...args) => nextTick(...args), editor: () => editor, openRoom: (...args) => openRoom(...args), openDirect: (...args) => openDirect(...args) });
  const agentDraft = createAgentDraft({ state: rs, ui, conversationIdForDm, refresh: () => connect(),
    store: () => { const target = rs.db; return target ? { get: (id) => target.drafts.get(id), put: draftWriter(target).put } : null; },
    onScreen: (id) => id === rs.roomId && conversationOnScreen(), label: (nick) => agentLabel(ui.agentProfiles, nick),
    hint: (text) => hint(text), resizeComposer: () => editor.resizeComposer(), openDraft: (id) => openDraft(id) });
  const { mediaSender, uploadMedia, probeVideoDims, revokeMedia, pickMedia, removeMedia, cancelCompress, pasteMedia, onDragOver, onDragLeave, onDrop, restoreMediaDraft, sendMedia } = createMediaUpload({ state: rs, ui, emoji: () => emoji, editor: () => editor, transcript: () => transcript, refreshDrafts: (...args) => refreshDrafts(...args) });
  const { openJump, canSearchChannel, canSearchGlobal, canSearch, openChannelSearch, recallSent } = createSearch({ state: rs, ui, openPopup: (...args) => openPopup(...args), polls: () => polls, isGroupRoom: (...args) => isGroupRoom(...args), isOpenRoom: (...args) => isOpenRoom(...args), unreadCount: (...args) => unreadCount(...args), roomLabelFor: (...args) => roomLabelFor(...args), conversationIdForDm: (...args) => conversationIdForDm(...args), contactList: (...args) => contactList(...args), activeChannelArchived: (...args) => activeChannelArchived(...args), offlineFolded: (...args) => offlineFolded(...args), blockedNicks: () => ui.safety.blocked, replaceComposerText: (...args) => replaceComposerText(...args) });
  const { replyThreadSummaryFor, replyThreadBroadcastParent, openReplyThread, showReplyThread, closeReplyThread, backFromReplyThread, activeReplyThreadRoot, activeReplyThreadReplies, replyThreadKeydown, sendReplyThread, abandonPendingThread, pickReplyThreadMedia, pasteReplyThreadMedia, removeReplyThreadMedia, onReplyThreadDragOver, onReplyThreadDragLeave, onReplyThreadDrop, canSendReplyThread } = createReplyThreadActions({ state: rs, ui, nextTick: (...args) => nextTick(...args), actions: () => actions, members: () => members, replyThreads: () => replyThreads, transcript: () => transcript, emoji: () => emoji, editor: () => editor, threadEditor: () => threadEditor, uploadMedia, probeVideoDims, openDirect: (...args) => openDirect(...args), openRoom: (...args) => openRoom(...args), queueConversationText: (...args) => queueConversationText(...args) });
  const { redactFor, redactLabel, confirmDelete, retryRedact, forgetThread, canEdit, canDelete, quoteMessage, startEdit, cancelEdit, saveEdit, editingMedia, removeEditingMedia } = createMessageEdit({ state: rs, ui, instance, nav, hint: (...args) => hint(...args), mediaView: () => mediaView, actions: () => actions, transcript: () => transcript, emoji: () => emoji, editor: () => editor });
  const { replaceComposerText, chooseCommand, chooseCommandByName, hint, runSlash, canStartCall, startCall, queueConversationText, runRemind, runPollVote, messageLink, copyMessageText, copyMessageLink } = createSlashCommands({ state: rs, ui, nav, transcript: () => transcript, editor: () => editor, giphy: () => giphy, addPrompts: () => addPrompts, polls: () => polls, emoji: () => emoji, actions: () => actions, people: () => people, openHelpDialog: (...args) => openHelpDialog(...args), reconnect: (...args) => reconnect(...args), logout: (...args) => logout(...args), activeConversation: (...args) => activeConversation(...args), isGroupRoom: (...args) => isGroupRoom(...args), openRoom: (...args) => openRoom(...args), send: (...args) => send(...args), loadRoomMembers: (...args) => loadRoomMembers(...args), connect: (...args) => connect(...args), openDirect: (...args) => openDirect(...args), callPanel: () => callPanel, replyThreadSummaryFor: (...args) => replyThreadSummaryFor(...args), currentParentWire: (...args) => currentParentWire(...args), openThreadForMessage: (...args) => openThreadForMessage(...args) });
  const { drainWelcome, stopWelcomeDrain } = createWelcomeDrain({ state: rs, ui, connect: (...args) => connect(...args) });
  const { hooks, wireSend, startSender } = createOutboxSync({ state: rs, ui, instance, connectionNotice: () => connectionNotice, autoRefresh: () => autoRefresh, welcome: () => welcome, people: () => people, typing: () => typing, reminderNotice: () => reminderNotice, seedReadMarker: (...args) => seedReadMarker(...args), scheduleMarkRead: (...args) => scheduleMarkRead(...args), applyServerMarker: (...args) => applyServerMarker(...args), drainWelcome: (...args) => drainWelcome(...args), forgetThread: (...args) => forgetThread(...args), resetReconnectBackoff: (...args) => resetReconnectBackoff(...args) });
  const { canSend, send, resend, cancel } = createComposerSend({ state: rs, ui, mediaSender, editor: () => editor, transcript: () => transcript, typing: () => typing, polls: () => polls, emoji: () => emoji, addPrompts: () => addPrompts, runSlash: (...args) => runSlash(...args), saveEdit: (...args) => saveEdit(...args), hint: (...args) => hint(...args), runRemind: (...args) => runRemind(...args), activeConversation: (...args) => activeConversation(...args), runPollVote: (...args) => runPollVote(...args), updateDraftNavigation: (...args) => updateDraftNavigation(...args), sendMedia: (...args) => sendMedia(...args), isLocallyEnqueueable: (...args) => isLocallyEnqueueable(...args), refreshDrafts: (...args) => refreshDrafts(...args), isGroupRoom: (...args) => isGroupRoom(...args) });
  const { signedInHint, preopenSocket, dropEarlySocket, reconnect, pullRefresh, resetReconnectBackoff, scheduleReconnect, openSocket, closeSocket } = createConnection({ state: rs, ui, url, presence: () => presence, typing: () => typing, connectionNotice: () => connectionNotice, connect: (...args) => connect(...args), wireSend: (...args) => wireSend(...args), refreshPresence: (...args) => refreshPresence(...args), clearRoomMembers: (...args) => clearRoomMembers(...args) });
  const { clearRoomMembers, loadRoomMembers, refreshPresence } = createRoomMembers({ state: rs, ui, members: () => members, presence: () => presence });
  const { cancelPhoneAnimation, applyNav, ownDm, linkThread, selectConversation, channelDeleted, leaveRemovedAgent, openRoom, openHome, goBack, canGoBack, canGoForward, goForward, openDms, openMore, openProfile, openPreferences, exitSettings, openSettings, openChannels, openInvitations, openIrc, openAgents, openAdmin, toggleThreads, openThreadParent, activeConversation, currentParentWire, threadNest, isExpanded, pickChannel, openHelpDialog, toggleRooms } = createRouting({ state: rs, ui, nav, transcript: () => transcript, mediaView: () => mediaView, typing: () => typing, actions: () => actions, menus: () => menus, links: () => links, reminderNotice: () => reminderNotice, giphy: () => giphy, editor: () => editor, openPopup: () => openPopup, welcome: () => welcome, pages: () => ({ settings, irc, agents, adminStatus, invitationsPage, admissionFounder, invitationAccept, admission }), nextTick: (...args) => nextTick(...args), hint: (...args) => hint(...args), dmPeerNick: (...args) => dmPeerNick(...args), pendingIdForNick: (...args) => pendingIdForNick(...args), openReplyThread: (...args) => openReplyThread(...args), clearDraftFocus: (...args) => clearDraftFocus(...args), abandonPendingThread: (...args) => abandonPendingThread(...args), closeReplyThread: (...args) => closeReplyThread(...args), cancelEdit: (...args) => cancelEdit(...args), focusLoadedDraft: (...args) => focusLoadedDraft(...args), draftWriter: (...args) => draftWriter(...args), loadRoomMembers: (...args) => loadRoomMembers(...args), restoreMediaDraft: (...args) => restoreMediaDraft(...args), revokeMedia: (...args) => revokeMedia(...args), maybeFocusComposer: (...args) => maybeFocusComposer(...args), scheduleMarkRead: (...args) => scheduleMarkRead(...args), connect: (...args) => connect(...args), applyChrome: (...args) => applyChrome(...args) });
  const { agentRequestLabel, agentRefreshes, refreshForAgent, offlineView, offlineFolded, copyAgentCommand } = createAgentNotices({ state: rs, ui, presence: () => presence, connect: (...args) => connect(...args) });
  const { showIrcResetNotes, ircResetOpen, ircResetDismiss } = createIrcResetNotes({ ui, openIrc: (...args) => openIrc(...args), openAdmin: (...args) => openAdmin(...args) });
  const { reactionsReady, chooseReaction } = createReactions({ state: rs, ui, actions: () => actions, activeConversation: (...args) => activeConversation(...args), hint: (...args) => hint(...args) });
  const { refreshWorkspaceChoices, pickWorkspace, saveWorkspaceOrder } = createWorkspaceDialog({ ui, signal: lifecycle.signal });
  createWindowEvents({ state: rs, ui, signal: lifecycle.signal, transcript: () => transcript, editor: () => editor, threadEditor: () => threadEditor, emoji: () => emoji, giphy: () => giphy, openJump: (...args) => openJump(...args), canSearchChannel: (...args) => canSearchChannel(...args), canSearchGlobal: (...args) => canSearchGlobal(...args), openChannelSearch: (...args) => openChannelSearch(...args), openSearchHit: ({ channel, isDirect, directNick, focusId }) => { rs.navIntent += 1; if (isDirect && directNick) nav.open({ kind: "dm", nick: directNick, focusMessageId: focusId }); else nav.open({ kind: "room", room: channel, focusMessageId: focusId }); }, selectConversation: (...args) => selectConversation(...args), openRoom: (...args) => openRoom(...args), openDirect: (...args) => openDirect(...args), replaceComposerText: (...args) => replaceComposerText(...args), chooseCommandByName: (...args) => chooseCommandByName(...args) });
  const { setBooting, releaseBoot, maybeFocusComposer, revealShell, applyChrome, resetPainted, paintNow, whenPainted } = createBoot({ ui, root });
  const { resetForAccountChange, resetAccountUi } = createAccountReset({ state: rs, ui, provisioning, agentRefreshes, controllers: () => ({ people, channelDrag, iphoneApp, profile, settings, channelCreate, newConversation, polls, jobCards, addPrompts, invitationsPage, admission, admissionFounder, irc, agents, adminStatus, branding, typing, reminderNotice, welcome, members, presence, bulkInvite, replyThreads, mediaView, menus, directDelete, channelPrefs, pairing, actions, editor, giphy, transcript, mediaSender }), stopWelcomeDrain: (...args) => stopWelcomeDrain(...args), clearRoomMembers: (...args) => clearRoomMembers(...args), applyUnreadChrome: (...args) => applyUnreadChrome(...args), closeReplyThread: (...args) => closeReplyThread(...args) });
  const { logout, connect, onPageHide, onPageShow } = createSession({ state: rs, ui, instance, nav, dmPeerIds, provisioning, controllers: () => ({ transcript, safety, pairing, profile, connectionNotice, peek, channelCreate, typing, irc, presence, replyThreads, settings, agents, adminStatus, invitationsPage, admissionFounder, mediaView, giphy, signIn, mediaSender }), closeSocket: (...args) => closeSocket(...args), cancelMarkRead: (...args) => cancelMarkRead(...args), clearDraftFocus: (...args) => clearDraftFocus(...args), resetAccountUi: (...args) => resetAccountUi(...args), setBooting: (...args) => setBooting(...args), applyChrome: (...args) => applyChrome(...args), preopenSocket: (...args) => preopenSocket(...args), dropEarlySocket: (...args) => dropEarlySocket(...args), releaseBoot: (...args) => releaseBoot(...args), scheduleReconnect: (...args) => scheduleReconnect(...args), signedInHint: (...args) => signedInHint(...args), resetForAccountChange: (...args) => resetForAccountChange(...args), refreshWorkspaceChoices: (...args) => refreshWorkspaceChoices(...args), showIrcResetNotes: (...args) => showIrcResetNotes(...args), clearRoomMembers: (...args) => clearRoomMembers(...args), ensurePendingDirect: (...args) => ensurePendingDirect(...args), peerAccountIdFor: (...args) => peerAccountIdFor(...args), ownDm: (...args) => ownDm(...args), dmPeerNick: (...args) => dmPeerNick(...args), pendingIdForNick: (...args) => pendingIdForNick(...args), hint: (...args) => hint(...args), selectConversation: (...args) => selectConversation(...args), linkThread: (...args) => linkThread(...args), loadRoomMembers: (...args) => loadRoomMembers(...args), activeConversation: (...args) => activeConversation(...args), openSocket: (...args) => openSocket(...args), whenPainted: (...args) => whenPainted(...args), revealShell: (...args) => revealShell(...args), provisionDirect: (...args) => provisionDirect(...args), revokeMedia: (...args) => revokeMedia(...args), resetPainted: (...args) => resetPainted(...args), restorePendingDirects: (...args) => restorePendingDirects(...args), refreshDrafts: (...args) => refreshDrafts(...args), wireSend: (...args) => wireSend(...args), hooks: (...args) => hooks(...args), paintNow: (...args) => paintNow(...args), applyUnreadChrome: (...args) => applyUnreadChrome(...args), scheduleMarkRead: (...args) => scheduleMarkRead(...args), draftWriter: (...args) => draftWriter(...args), restoreMediaDraft: (...args) => restoreMediaDraft(...args), startSender: (...args) => startSender(...args), resetReconnectBackoff: (...args) => resetReconnectBackoff(...args) });
  Object.assign(ui, {
    commandPaletteStyle: (selector?: string) => commandPaletteStyle(ui.isDesktop, selector),
    giphyPanelStyle: () => giphyPanelStyle(ui.isDesktop),
    placePlusMenu,
    placeMenuUnder,
    fenceHtml,
    send,
    resend,
    cancel,
    canEdit,
    canDelete,
    quoteMessage,
    startEdit,
    cancelEdit,
    saveEdit,
    isEditing: () => !!ui.editingMessageId,
    redactFor,
    redactLabel,
    retryRedact,
    stateLabel,
    agentRequestLabel,
    canSend,
    formatTime,
    formatThreadTime,
    textSegments: shownSegments,
    // An agent's offline notice as a card, or null for every other line (see agent-offline.ts).
    agentOffline: offlineView,
    // GitHub webhook updates (issues, PRs, discussions, releases) as cards (see github-card.ts).
    githubCard: githubEventCard,
    copyAgentCommand,
    // Link previews also cover links inside list items.
    linkSegments: (text: string) => shownSegments(text).flatMap((segment) => segment.parts ?? [segment]),
    openMessageLink,
    youtubeId,
    embedImageUrl,
    editingMedia,
    removeEditingMedia,
    draftsList,
    openDraft,
    deleteDraft,
    lucideIcon,
    pickMedia,
    pasteMedia,
    removeMedia,
    cancelCompress,
    onDragOver,
    onDragLeave,
    onDrop,
    reconnect,
    toggleRooms,
    openRoom, openHome, openProfile, openPreferences, exitSettings, openSettings,
    openChannels, openInvitations, openIrc, openAgents, openAdmin,
    isOpenRoom,
    openThreadParent,
    toggleThreads,
    threadNest,
    isExpanded,
    pickChannel,
    openJump,
    jumpShortcut: isApplePlatform() ? "⌘K" : "Ctrl K",
    inNativeShell: inMacApp() || inIosApp(),
    oauthHref: (provider: "github" | "google") => {
      const next = ui.peekRoom
        ? `/#${ui.peekRoom.replace(/^#/, "")}`
        : signInNext(routeFromMount(location.pathname, location.hash, location.search), location.origin);
      return `/auth/oauth/${provider}?next=${encodeURIComponent(next)}`;
    },
    canSearchChannel,
    canSearch,
    openChannelSearch,
    canStartCall,
    startCall: () => startCall(),
    callCard: (text: string) => parseCallMessage(text),
    callCardStale: (message: Message) => isCallStale(transcript.displayedMessages(), message),
    activeChannelArchived,
    threadForMessage,
    openThreadForMessage,
    threadRootTextDiffers,
    replyThreadSummaryFor,
    replyThreadBroadcastParent,
    openReplyThread,
    closeReplyThread,
    copyMessageText,
    copyMessageLink,
    backFromReplyThread,
    activeReplyThreadRoot,
    activeReplyThreadReplies,
    sendReplyThread,
    replyThreadKeydown,
    pickReplyThreadMedia,
    pasteReplyThreadMedia,
    removeReplyThreadMedia,
    onReplyThreadDragOver,
    onReplyThreadDragLeave,
    onReplyThreadDrop,
    canSendReplyThread,
    reactionPresets: DEFAULT_REACTIONS,
    messageText: (message: Message | null | undefined) => messageBodyText(message && isActionText(message.text) ? actionBody(message.text) : String(message?.text ?? ""), instance, (href) => ui.embeds[href]?.kind === "image"),
    isAction: (message: Message | null | undefined) => !!message && isActionText(message.text),
    chooseReaction,
    reactionsReady,
    conversationSyncing: () => {
      void ui.readyVersion;
      if (!ui.authenticated || !ui.currentConversationId || ui.pendingDm || ui.pendingThread) return false;
      if (ui.transcriptLoading || ui.messages.length > 0) return false;
      return ui.phase !== "live" || !rs.sync?.isReady(ui.currentConversationId);
    },
    hideActiveTooltip,
    reactionChips: (message: Message | null) => (message ? reactionChips(ui.reactions, message.serverId) : []),
    reactionTooltip: (message: Message, emoji: string) => reactionTooltip(ui.reactions, message.serverId, emoji, ui.account),
    goBack,
    canGoBack,
    canGoForward,
    goForward,
    isGiphyUrl,
    avatarUrl: (nick: string) => personAvatarUrl(nick),
    mentionAgent: (nick: string) => agentMention(ui.agentProfiles, nick),
    // Agents show the name the sidebar uses; people keep their nick.
    authorName: (nick: string) => agentLabel(ui.agentProfiles, nick),
    agentAttached: (nick: string) => presence.agents[foldIdentifier(nick || "")] === true,
    avatarStatus: (nick: string) => presence.status(nick, foldIdentifier(nick || "") === foldIdentifier(ui.account) ? profile.profileSaved.availability : undefined, foldIdentifier(nick || "") === foldIdentifier(ui.account) ? profile.profileForm.badge : undefined),
    avatarStatusLabel: (nick: string) => presence.label(nick, foldIdentifier(nick || "") === foldIdentifier(ui.account) ? profile.profileSaved.availability : undefined, foldIdentifier(nick || "") === foldIdentifier(ui.account) ? profile.profileForm.badge : undefined),
    logout,
    openDirect,
    contactList,
    retryPendingDirect,
    openSticky: (id: string) => agentDraft.open(id) || ircResetOpen(id) || autoRefresh.open(id) || reminderNotice.open(id),
    dismissSticky: (id: string) => agentDraft.dismiss(id) || ircResetDismiss(id) || autoRefresh.dismiss(id) || reminderNotice.dismiss(id),
    dismissAllStickies: () => reminderNotice.dismissAll(),
    starredItems,
    channelList,
    directList,
    agentList,
    headerTitle,
    headerSubtitle,
    headerTooltip,
    channelHeading,
    groupSections,
    groupIconUrl,
    // A channel chip in a message shows its project's icon when the channel belongs to one.
    channelChipIcon: (channel: string) => groupIconUrl(groupChannel(channel)?.group),
    mentionableChannels: () => {
      const active = ui.direct ? "" : currentParentWire() || String(ui.channel ?? "");
      const activeGroupSlug = active ? groupChannel(active)?.group.slug ?? "" : "";
      return (ui.channels as { wireTarget?: string }[])
        .filter((item) => item.wireTarget && !isGroupRoom(item.wireTarget))
        .map((item) => {
          const wireTarget = item.wireTarget!;
          const found = groupChannel(wireTarget);
          return {
            wireTarget,
            label: found?.name ?? "",
            icon: groupIconUrl(found?.group),
            activeGroup: !!activeGroupSlug && found?.group.slug === activeGroupSlug,
          };
        });
    },
    toggleGroup,
    groupBadge: (rows: readonly { conversationId: string }[]) => badgeText(unreadSum(rows)),
    unreadSum,
    groupList,
    roomLabelFor,
    isStarred: (id: string) => ui.starred.includes(id),
    isMuted: (target: string) => ui.mutedRooms.includes(target),
    unreadCount,
    badgeText: (id: string) => badgeText(unreadCount(id)),
    threadsUnread,
    threadsBadge: () => badgeText(threadsUnread()),
    homeDot,
    dmsDot,
    // Phone tab bar: on the tab roots and More pages, never over a conversation, where the composer sits in its place.
    phoneTabBar: () => ui.view.showsTabBar,
    toggleMute,
    conversationIdForDm,
    toggleStar,
    openDms,
    openMore,
    formatPairCode,
    pairRequestSummary,
    normalizePairCode,
    validSignInEmail,
  });

  const signIn = createSignIn(Alpine.reactive, ui);
  const nextTick = (callback?: () => void) => Alpine.nextTick(callback);
  const session: ClientSession = { scope: () => rs.scope, key: () => rs.currentScope, stopped: () => rs.stopped, signingOut: () => rs.signingOut };
  // A DM the last grant does not list (closed here, or just started by the other person) got a
  // message; refresh the grant so it appears and its history loads. Known DMs need nothing.
  // Phone pairing by QR: the desktop card that shows a one-time code, and the phone's scanner.
  const phoneOffer = createPhoneOffer(Alpine.reactive, { onPhone: () => { ui.hasPhone = true; } });
  const scanner = createQrScanner(Alpine.reactive, { origin: () => location.origin, onSignedIn: () => { void connect(); }, navigate: (url) => { void openWorkspaceLink(url, window as never); } });
  const agentBack = createAgentBackToast();
  const pairing = createDevicePairing(Alpine.reactive, { core: ui, nextTick, session, suspended: () => rs.suspended, viewEpoch: () => rs.renderEpoch, email: () => signIn.email,
    onOfferRedeemed: (data) => phoneOffer.redeemed(data),
    onReplyThreads: () => { void replyThreads.load(); },
    onPoll: (id) => polls.changed(id),
    onNotify: (data) => { showShellNotification(data, window as never); },
    onStreamReady: () => { polls.refreshAll(); void replyThreads.load(); },
    onAgentDraft: (data) => { void agentDraft.receive(data); },
    onDirect: (channel) => { if (!rs.authorized.some((item) => item.kind === "dm" && foldIdentifier(item.wireTarget) === foldIdentifier(channel))) void connect(); },
    // Another device (or person) changed this account's channels. Wait out a refresh already under
    // way, which may have read /auth/me before the change, then refresh only if the list disagrees.
    onChannels: (channel, member, deleted) => {
      if (deleted) { channelDeleted(channel); return; }
      void rs.connecting.catch(() => {}).then(() => {
        if (rs.authorized.some((item) => item.kind !== "dm" && foldIdentifier(item.wireTarget) === foldIdentifier(channel)) !== member) void connect();
      });
    },
    onAgentPresence: (nick, attached) => {
      // A returning agent gets a toast, not a transcript line, and only while its DM is on screen.
      const viewing = !!ui.direct && foldIdentifier(String(ui.channel ?? "")) === foldIdentifier(nick);
      if (agentBack(foldIdentifier(nick), attached, viewing)) hint(`${agentLabel(ui.agentProfiles, nick)} is back online`);
      presence.setAgentAttached(nick, attached); agents.setPresence(nick, attached); refreshForAgent(nick);
    },
    onAgentPending: () => { if (ui.agentsRoute) void agents.load(); },
    onAgentConnectRequest: (data) => agents.showRequest(data),
    onAgentRequests: (data) => { ui.agentRequests = data?.accountId === rs.authenticatedAccountId ? data.requests : []; },
    onAgentRemoved: (nick) => {
      agents.dropRow(nick);
      presence.setAgentAttached(nick, false);
      ui.agentProfiles = forgetAgent(ui.agentProfiles, nick);
      leaveRemovedAgent(nick);
      void connect();
    },
    onAgentUpdated: (data) => {
      const known = isAgentNick(ui.agentProfiles, data.nick);
      const next = applyAgentUpdate(ui.agentProfiles, data);
      if (next) ui.agentProfiles = next;
      agents.applyUpdate(data);
      if (!known || !ui.directs.some((item: { nick: string }) => foldIdentifier(item.nick) === foldIdentifier(data.nick))) void connect();
    } });
  const welcome = createFounderWelcome(Alpine.reactive, {
    load: async () => {
      const response = await fetch("/api/welcome", { cache: "no-store", credentials: "same-origin" });
      // 404 means this account is not the founder: keep the control hidden.
      if (!response.ok) return null;
      const body = await response.json().catch(() => ({})) as { enabled?: unknown; pending?: unknown };
      return { enabled: body.enabled === true, pending: Number.isFinite(body.pending) ? Number(body.pending) : 0 };
    },
    save: async (enabled: boolean) => {
      const response = await fetch("/api/welcome", {
        method: "PUT", credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled }),
      });
      if (!response.ok) throw new Error("Could not save the setting.");
    },
    drain: drainWelcome,
  });
  const profile = createProfilePage(Alpine.reactive, { core: ui, nextTick, session, welcome, setName: (name) => { ui.me = name; }, accountDeleted: () => logout({ deleted: true }) });
  const settings = createSettingsPage(Alpine.reactive, { core: ui, nextTick, session });
  const channelCreate = createChannelsPage(Alpine.reactive, { core: ui, session, connect, openRoom, part: (channels) => { wireSend(`PART ${channels.join(",")}`); }, browse: () => openChannels() });
  const accountIdFor = (nick: string): string | undefined => ui.accountIds[foldIdentifier(nick)];
  // Your own picture follows the profile page's local version; everyone else uses the server's.
  // Agents draw their harness mark instead of an upload.
  const personAvatarUrl = (nick: string): string => avatarUrl(nick, foldIdentifier(nick) === foldIdentifier(ui.account) ? profile.avatarVersion : ui.avatarVersions[foldIdentifier(nick)], agentFor(ui.agentProfiles, nick)?.harness);
  // Poll cards and the create-poll dialog. A card belongs to a channel the transcript shows; the
  // dialog posts to the channel the composer is on, never a DM or thread.
  const roomWire = (item: AuthorizedConversation | undefined) => item?.kind === "room" ? item.wireTarget : null;
  const polls = createPolls(Alpine.reactive, {
    // Signed out on /open-chat, the peek payload carries the poll views itself (peek.ts).
    enabled: () => ui.helpers.includes("poll") || (!ui.authenticated && !!ui.peekRoom),
    me: () => ui.account,
    wireFor: (conversationId) => roomWire(rs.authorized.find((item) => item.conversationId === conversationId)) ?? (!ui.authenticated && ui.peekRoom && conversationId === ui.currentConversationId ? ui.peekRoom : null),
    composerChannel: () => ui.activeThread ? null : roomWire(activeConversation()),
    nextTick,
  });
  // Job digest cards: only from a bot account listed in the open channel's members.
  const jobCards = createJobCards(Alpine.reactive, { isBot: (nick) => isBotRow(ui.roomMemberRows, nick) });
  const newConversation = createNewConversation(Alpine.reactive, { core: ui, session, nextTick, connect, openDirect: (nick, accountId) => {
    // People search supplies verified identity; registration enables the existing optimistic path.
    if (accountId) {
      ui.accountIds[foldIdentifier(nick)] = accountId;
      if (!ui.contacts.some((contact: string) => foldIdentifier(contact) === foldIdentifier(nick))) ui.contacts.push(nick);
    }
    return openDirect(nick);
  }, openRoom, accountIdFor, avatarUrl: personAvatarUrl });
  const invitationsPage = createInvitationsPage(Alpine.reactive, { core: ui, session });
  const bulkInvite = createBulkInvite(Alpine.reactive, { core: ui, session, nextTick });
  const destinationReachable = (result: { type?: string; channel?: string; nick?: string }): boolean => result.type === "direct"
    ? ui.directs.some((item: { nick: string }) => foldIdentifier(item.nick) === foldIdentifier(result.nick || ""))
    : rs.authorized.some((item) => item.kind !== "dm" && foldIdentifier(item.wireTarget) === foldIdentifier(result.channel || ""));
  const invitationAccept = createInvitationAccept(Alpine.reactive, {
    session,
    connect,
    openDirect,
    openRoom,
    goHome: () => openHome(),
    logout: () => logout(),
    authenticatedAccountId: () => rs.authenticatedAccountId,
    destinationReachable,
  });
  const admission = createAdmissionScreen(Alpine.reactive, {
    core: ui,
    session,
    connect,
    openDirect,
    openRoom,
    goHome: () => openHome(),
    logout: () => logout(),
    authenticatedAccountId: () => rs.authenticatedAccountId,
    destinationReachable,
  });
  const admissionFounder = createAdmissionFounder(Alpine.reactive, { core: ui, session });
  const irc = createIrcPage(Alpine.reactive, { core: ui, session, nextTick });
  const agents = createAgentsPage(Alpine.reactive, { core: ui, session, openDm: (nick) => { void openDirect(nick); },
    onRows: (rows) => { ui.agentProfiles = mergeAgents(ui.agentProfiles, rows, { owner: String(ui.account ?? ""), allAgents: true }); },
    onRemoved: (nick) => { ui.agentProfiles = forgetAgent(ui.agentProfiles, nick); leaveRemovedAgent(nick); void connect(); } });
  const adminStatus = createAdminPage(Alpine.reactive, { core: ui, session, connect, openRoom });
  const branding = createWorkspaceIcon(Alpine.reactive, { core: ui, session });
  // A fired reminder in the remind DM raises a sticky toast unless that DM is on screen.
  const connectionNotice = createConnectionNotice({
    show: (text) => { ui.error = text; },
    clear: () => { if (ui.error === CONNECTION_ERROR) ui.error = ""; },
  });
  // A deploy restarts the server: each reconnect compares the served build with this page's.
  const autoRefresh = createAutoRefresh({
    core: ui,
    loaded: loadedBuild(document),
    fetchVersion: () => fetch("/api/version", { cache: "no-store" }).then((response) => response.json()).then((body) => String(body?.version ?? "")),
    hidden: () => document.hidden,
    busy: () => Boolean(String(ui.composer ?? "").trim()) || Boolean(ui.editingMessageId) || Boolean(ui.media) || ui.mediaBusy || Boolean(ui.mediaCompress) || Boolean(ui.pendingThread)
      || scanner.open || document.querySelector("dialog[open]") !== null,
    reload: () => location.reload(),
    storage: (() => { try { return sessionStorage; } catch { return null; } })(),
  });
  const reminderNotice = createReminderNotice({ core: ui, origin: instance, onScreen: (id) => id === rs.roomId && conversationOnScreen(), open: (nick) => { void openDirect(nick); }, openLink: openMessageLink });
  // Ephemeral IRCv3 typing state over the live connection. The send path reuses the same socket,
  // capability, ownership and readiness gates as the outbox; nothing here is persisted or queued.
  const typing = createTypingIndicators(Alpine.reactive, {
    self: () => rs.scope?.account ?? "",
    isAuthorized: (id) => rs.directories.has(id),
    current: () => ui.currentConversationId,
    label: (account) => agentLabel(ui.agentProfiles, account),
    send: (value) => {
      if (rs.stopped || rs.signingOut || !ui.sendOwner) return;
      if (!rs.capsOk || !rs.roomId || rs.socket?.readyState !== WebSocket.OPEN) return;
      if (!(rs.sync?.isReady(rs.roomId) ?? false)) return;
      const item = rs.authorized.find((entry) => entry.conversationId === rs.roomId);
      if (item) wireSend(typingLine(item.wireTarget, value));
    },
  });
  const openPopup = createPopupOpener();
  const menus = createConversationMenu(Alpine.reactive, { core: ui, openPopup });
  const channelDrag = createChannelDrag(Alpine.reactive, {
    list: channelList,
    order: () => ui.channelOrder,
    setOrder: (ids) => { ui.channelOrder = ids; },
    saveOrder: (ids) => { saveChannelOrder(ids); },
    closeMenus: () => { menus.close(); },
    nextTick,
  });
  // The instance rail's drag: the tiles it shows in full, apart from app.slirc.org when only offered.
  const railDrag = createRailDrag(Alpine.reactive, {
    visible: () => railWorkspaces(ui.workspaceChoices, ui.railExpanded, workspaceActivity(ui.workspaceUnread, location.origin)).shown.filter((row) => !row.note).map((row) => row.origin),
    all: () => ui.workspaceChoices.map((row) => row.origin),
    setOrder: (origins) => { ui.workspaceChoices = orderWorkspaces(ui.workspaceChoices, origins); },
    saveOrder: (origins) => { saveWorkspaceOrder(origins); },
    nextTick,
    onStart: hideActiveTooltip,
  });
  const channelPrefs = createChannelSettings(Alpine.reactive, { core: ui, nextTick, session, closeMenu: openPopup, onDeleted: (channel) => channelDeleted(channel) });
  const directDelete = createDirectDelete(Alpine.reactive, { core: ui, nextTick, session, authorized: () => rs.authorized, nav, connect, closeMenu: openPopup });
  const presence = createPresence(Alpine.reactive, wireSend);
  const safety = createSafety(Alpine.reactive, { core: ui, channelFor: (message) => rs.authorized.find((item) => item.conversationId === message.conversationId)?.wireTarget ?? "" });
  const people = createPeopleCard(Alpine.reactive, { core: ui, openPopup, sendWhois: (nick) => { if (rs.socket?.readyState !== WebSocket.OPEN) return false; rs.socket.send(`WHOIS ${nick}\r\n`); return true; }, activeChannel: () => activeConversation()?.wireTarget ?? "", openRoom, openDirect: (nick) => openDirect(nick, true), focusComposer: () => { void Alpine.nextTick(() => maybeFocusComposer(true)); }, conversations: () => rs.authorized, directs: () => ui.directs, channelDetails: () => ui.channelDetails, threads: () => ui.threads });
  // Right members rail: reads the runtime's one authorized fetch and the existing presence controller.
  const members = createMembersPanel(Alpine.reactive, {
    core: ui,
    canShow: () => membersPanelVisible({
      authenticated: ui.authenticated, stopped: rs.stopped,
      direct: ui.direct, threaded: !!ui.activeThread, channel: String(ui.channel ?? ""),
      route: ui.view.routed,
      authorized: !!rs.roomId && rs.directories.has(rs.roomId),
      publicRoom: ui.openRooms[String(ui.channel ?? "")] === true,
    }),
    request: () => loadRoomMembers(activeConversation(), rs.roomId),
    status: (nick) => presence.status(nick),
    label: (nick) => presence.label(nick),
    avatarUrl: personAvatarUrl,
    agent: (nick) => agentFor(ui.agentProfiles, nick),
    openProfile,
    openWhois: (nick) => people.openWhois(nick),
    focusToggle: () => document.querySelector<HTMLElement>(".members-toggle")?.focus(),
  });
  const callPanel = createCallPanel(Alpine.reactive, {
    title: () => headerTitle(),
    openWindow: (url) => { openCallWindow(url, headerTitle()); },
    start: (topic) => startCall(topic),
    nextTick: (callback) => { void nextTick(callback); },
    place: placeMenuUnder,
    focusConfirm: () => document.querySelector<HTMLElement>(".call-confirm [data-confirm]")?.focus(),
  });
  const mediaView = createMediaView(Alpine.reactive, { core: ui, nextTick, openPopup, session, origin: instance,
    autoCollapsed: (message) => collapsesOlderGiphy({ channel: String(ui.channel ?? ""), coarse: COARSE, open: isOpenRoom(String(ui.channel ?? "")), direct: !!ui.direct, thread: !!ui.activeThread }) && isOlderGiphy(transcript.displayedMessages(), message) });
  const transcript = createTranscript({ core: ui, nextTick, authorized: () => rs.authorized, stopped: () => rs.stopped, menuOpenId: () => actions.actionMessageId, linkOpen: () => !!links.linkPopup, closeLink: () => links.closeLinkPopup(false), onPinChange: (pinned) => { if (pinned) scheduleMarkRead(); }, hidden: (message) => polls.hidesTally(message) || offlineFolded(message) || githubCardSuperseded(message, ui.messages as Message[]), rememberEmbed: (url, meta) => { if (rs.scope) rememberEmbed(rs.scope.accountId, url, meta); } });
  const peek = createPeekView({ ui, polls, scrollToBottom: (force) => transcript.scrollToBottom(force), nextTick: (callback) => { void nextTick(callback); }, signedInBefore: () => signedInHint(), openRoom: (room) => nav.open({ kind: "room", room }, { replace: true }) });
  peek.start();
  const giphy = createGiphyPicker(Alpine.reactive, { core: ui, session, openPopup, roomId: () => rs.roomId, isAuthorized: (id) => rs.directories.has(id), queueConversationText });
  const emoji = createEmojiPicker(Alpine.reactive, { core: ui, openPopup, nextTick, getCaret: () => {
    const input = document.querySelector<HTMLElement>("#input");
    return input ? editor.composerSelectionOffset(input) : ui.composer.length;
  }, insert: (row) => editor.chooseEmoji(row) });
  const editor = createComposerEditor(Alpine.reactive, { core: ui, nextTick, draftComposer: () => ui.pendingThread ? null : rs.composer, roomId: () => rs.roomId, rememberText: (text) => { if (rs.roomId && !ui.pendingThread) rs.composerTextByConversation.set(rs.roomId, text); }, updateDraftNavigation, send, cancelEdit, chooseCommand, closeGiphy: giphy.closeGiphy, moveGiphy: giphy.moveGiphy, giphy, onChatScroll: transcript.onChatScroll, scrollToBottom: transcript.scrollToBottom, coarse: COARSE, emoji, recallSent: (direction) => recallSent(direction), onActivity: (text) => { if (!ui.editingMessageId && !ui.pendingThread) typing.noteTyping(text); }, onBlur: () => typing.stopTyping(), answerAddPrompt: (key) => addPrompts.answer(ui.currentConversationId, key), resolveChannel: resolveChannelMention, channelIcon: (channel) => groupIconUrl(groupChannel(channel)?.group), origin: instance });
  const noopEmoji = { isOpen: () => false, move: () => {}, dismiss: () => {}, choose: () => {}, reset: () => {}, syncCaret: () => {}, arm: () => {}, cancel: () => {} };
  const threadEditor = createComposerEditor(Alpine.reactive, { core: ui, nextTick, draftComposer: () => null, roomId: () => null, rememberText: () => {}, updateDraftNavigation: () => {}, send: sendReplyThread, cancelEdit: () => {}, chooseCommand: () => {}, closeGiphy: () => {}, moveGiphy: () => {}, giphy: { giphyOpen: false, giphyResults: [], giphyError: "" }, onChatScroll: () => {}, scrollToBottom: () => {}, coarse: COARSE, emoji: noopEmoji, onActivity: () => {}, onBlur: () => { ui.replyThreadFocused = false; }, resolveChannel: resolveChannelMention, channelIcon: (channel) => groupIconUrl(groupChannel(channel)?.group), origin: instance, inputSelector: "#reply-thread-input", getText: () => String(ui.replyThreadDraft ?? ""), setText: (text) => { ui.replyThreadDraft = text; }, manageViewport: false, onEscape: closeReplyThread, onCaretChange: (offset) => { ui.replyThreadCaret = offset; } });
  const actions = createMessageActions(Alpine.reactive, { core: ui, nextTick, openPopup, canEdit, canDelete, startEdit, quoteMessage, openThreadForMessage, chooseReaction, focusComposer: () => editor.focusComposer(), deleteMessage: confirmDelete, focusAfterDelete: maybeFocusComposer,
    messageLink, setReminder: runRemind, customEmoji: () => emoji.custom });
  const links = createLinkActions(Alpine.reactive, { core: ui, nextTick, openPopup, canEdit, startEdit, setComposerSelection: editor.setComposerSelection, displayOffsetAtSource: editor.displayOffsetAtSource });
  // Inline Add / Ignore notes for /invite @nick and helper mentions; desktop hands focus back to the composer.
  const addPrompts = createAddPrompts(Alpine.reactive, { session, self: () => String(ui.account ?? ""), nextTick, reveal: (force) => transcript.scrollToBottom(force),
    serverIdFor: (messageId) => ui.messages.find((message: Message) => message.id === messageId)?.serverId,
    restoreFocus: () => { if (!COARSE) maybeFocusComposer(); } });
  const readmeCard = createReadmeCard(Alpine.reactive, { core: ui, nextTick: (callback) => { void nextTick(callback); } });
  Object.assign(ui, { readmeCard });
  const messageView = createMessageView({ embeds: () => ui.embeds, linkSegments: ui.linkSegments, messageText: ui.messageText, isGiphyUrl, embedImageUrl, playerCard: mediaView.playerCard, isMediaError: mediaView.isMediaError, redactFor, stampedReaction: () => actions.stampedReaction });
  Object.assign(ui, { safety, polls, jobCards, replyThreads, addPrompts, transcript, giphy, emoji, pairing, phoneOffer, scanner, signIn, profile, settings, channelCreate, newConversation, invitationsPage, bulkInvite, invitationAccept, admission, admissionFounder, irc, agents, adminStatus, branding, typing, members, callPanel, menus, channelDrag, railDrag, channelPrefs, directDelete, people, mediaView, messageView, actions, editor, threadEditor, links });

  const unsubscribeNav = nav.$state.subscribe(applyNav);
  applyNav(nav.$state.get());
  {
    // A pairing link (/agents#connect=…) opens the Allow card on Agents, after sign-in if need be.
    const connectToken = stashConnectToken();
    const initialRoute = connectToken ? "/agents" : routeFromMount(location.pathname, location.hash, location.search);
    const parsed = parseRoute(initialRoute, instance);
    rs.pendingInitialRoute = parsed ? "" : initialRoute;
    const initial: Screen = parsed ?? { kind: "tab", tab: "home" };
    nav.open(initial, { replace: true });
  }
  window.addEventListener("popstate", (event) => {
    rs.navIntent += 1;
    nav.pop(routeFromMount(location.pathname, location.hash, location.search), event.state ?? undefined);
    // Safari already animates edge-back; do not fade the restored page a second time.
    transcript.noFade();
  }, { signal: lifecycle.signal });
  applyChrome();

  function stateLabel(message: Message): string {
    switch (message.state) {
      case "saving": return "saving";
      case "queued": return "queued";
      case "sending": return "sending";
      case "uncertain": return "uncertain — not retried";
      case "failed": return `failed${message.error ? `: ${message.error}` : ""}`;
      default: return "";
    }
  }

  // A thread started before an edit still belongs to the edited message.
  function threadForMessage(message: Message): ThreadGrant | undefined {
    const parent = currentParentWire();
    for (const id of [message.serverId, ...(message.chain ?? []).slice().reverse()]) {
      const thread = threadForRoot(ui.threads, parent, id);
      if (thread) return thread;
    }
    return undefined;
  }

  // Open the IRCv3 +reply thread panel inside the current channel or DM.
  async function openThreadForMessage(message: Message): Promise<void> {
    actions.closeActions();
    const item = activeConversation();
    const parent = currentParentWire();
    if (!item || item.kind === "thread" || !parent || message.state !== "confirmed" || !message.serverId) {
      ui.threadError = "Threads start from a confirmed channel or DM message.";
      return;
    }
    openReplyThread(message);
  }

  Object.assign(ui, {
    // Sidebar shortcut: straight to Devices with a code showing.
    addPhone(): void { openSettings(); void phoneOffer.show(); },
    dismissPhoneShortcut(): void { dismissPhoneShortcut(rs.authenticatedAccountId); ui.phoneShortcutDismissed = true; },
    dismissInstallBanner(): void { dismissInstallBanner(); ui.installBanner = false; },
    // The instance rail sits on the far left of the desktop layout, outside the channel sidebar.
    railVisible(): boolean { return ui.authenticated && ui.isDesktop; },
    // The shell loads its picker in place of this page; nothing here needs saving first.
    switchWorkspace(): void { void switchShellWorkspace().catch(() => {}); },
    // The workspace dialog: this workspace shows at once, the saved ones when they arrive.
    // An app build that can't list them opens its own picker, so no saved workspace looks lost.
    openWorkspaces(): void {
      if (!shellListsWorkspaces()) { void switchShellWorkspace().catch(() => {}); return; }
      Object.assign(ui, { workspaceAddress: "", workspaceError: "", workspaceBusy: false, workspaceDialog: true });
      refreshWorkspaceChoices();
    },
    closeWorkspaces(): void { if (!ui.workspaceBusy) ui.workspaceDialog = false; },
    pickWorkspace,
    // The rail's icons, and how many sit behind its "+n" control.
    railRows() { return railWorkspaces(ui.workspaceChoices, ui.railExpanded, workspaceActivity(ui.workspaceUnread, location.origin)); },
    railBadge(origin: string): string { const count = origin === location.origin ? 0 : ui.workspaceUnread[origin] || 0; return count > 0 ? badgeText(count) : ""; },
    toggleRail(): void {
      ui.railExpanded = !ui.railExpanded;
      writeRailExpanded(ui.railExpanded);
      if (typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches) return;
      ui.railMoving = true;
      setTimeout(() => { ui.railMoving = false; }, RAIL_MOTION.duration + 20);
    },
    animateRail(el: HTMLElement): void { animateListHeight(el, undefined, RAIL_MOTION); },
    workspaceCount(): number { return savedWorkspaceCount(ui.workspaceChoices); },
    workspaceFilter(): WorkspaceFilter { return filterWorkspaces(ui.workspaceChoices, ui.workspaceAddress); },
    animateListHeight,
    // Enter in the search field: the first match, or the typed address when nothing matches.
    openTypedWorkspace(): void {
      if (!String(ui.workspaceAddress).trim()) return;
      const { rows, open } = filterWorkspaces(ui.workspaceChoices, ui.workspaceAddress);
      if (!open) { if (rows[0]) pickWorkspace(rows[0].origin); return; }
      if (!open.origin) { ui.workspaceError = "That isn't a workspace address. Check the spelling."; return; }
      pickWorkspace(open.origin);
    },
    // The "Get the iPhone app" rows call this when they become visible, once per account.
    loadIphoneApp(account: string): void { void iphoneApp.load(account); },
    init(): void {
      installDialogKeys();
      const workspaceDialog = document.getElementById("workspace-dialog");
      const workspaceField = document.getElementById("workspace-address") as HTMLInputElement | null;
      if (workspaceDialog && workspaceField) installWorkspaceKeys(workspaceDialog, workspaceField);
      const connectingDim = createConnectingDim((on) => { document.body.classList.toggle("connecting-dim", on); });
      Alpine.effect(() => { connectingDim.set(ui.authenticated && ui.phase === "connecting"); });
      // Collapsed sidebar sections stay collapsed across reloads on this device.
      restoreSidebarSections();
      Alpine.effect(() => { saveSidebarSections(); });
      lifecycle.signal.addEventListener("abort", () => { connectingDim.set(false); });
      window.addEventListener("pagehide", onPageHide, { signal: lifecycle.signal });
      window.addEventListener("pageshow", onPageShow, { signal: lifecycle.signal });
      document.addEventListener("visibilitychange", scheduleMarkRead, { signal: lifecycle.signal });
      // A pairing code is a login while it lives and the scanner holds the camera: both end when the page hides.
      document.addEventListener("visibilitychange", () => { if (document.hidden) { phoneOffer.close(); scanner.hidden(); } }, { signal: lifecycle.signal });
      window.addEventListener("focus", scheduleMarkRead, { signal: lifecycle.signal });
      document.addEventListener("visibilitychange", () => autoRefresh.visibility(), { signal: lifecycle.signal });
      for (const name of ["pointerdown", "keydown", "wheel", "touchstart"]) document.addEventListener(name, () => autoRefresh.activity(), { signal: lifecycle.signal, capture: true, passive: true });
      if (COARSE && edgeSwipeWanted(window as never)) installEdgeSwipe(lifecycle.signal);
      watchLayout((desktop) => { openPopup(); members.close(); ui.isDesktop = desktop; applyNav(nav.$state.get()); applyChrome(); }, lifecycle.signal);
    },
    destroy(): void {
      openPopup();
      lifecycle.abort(); unsubscribeNav();
      cancelPhoneAnimation();
      rs.stopped = true; autoRefresh.stop(); closeSocket(); connectionNotice.reset(); rs.outbox?.stop(); rs.projection?.dispose(); rs.unreadProjection?.dispose(); rs.unreadProjection = null; cancelMarkRead();
      pairing.stop(); phoneOffer.destroy(); scanner.destroy(); settings.destroy(); channelCreate.destroy(); newConversation.destroy(); addPrompts.destroy(); invitationsPage.destroy(); invitationAccept.destroy(); admission.destroy(); admissionFounder.destroy(); irc.destroy(); agents.destroy(); adminStatus.destroy(); branding.reset(); typing.destroy(); members.destroy(); callPanel.destroy(); channelDrag.reset(); railDrag.reset(); document.body.classList.toggle("members-docked", false); transcript.reset();
    },
  });

  return { ui, safety, transcript, peek, giphy, emoji, pairing, phoneOffer, scanner, signIn, profile, welcome, settings, channelCreate, newConversation, addPrompts, invitationsPage, bulkInvite, invitationAccept, admission, admissionFounder, irc, agents, adminStatus, typing, members, menus, channelDrag, railDrag, channelPrefs, directDelete, people, mediaView, actions, editor, links,
    connect, onPageHide, onPageShow, openPopup, pullRefresh };
}
