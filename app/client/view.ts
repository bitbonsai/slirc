export type ViewState = {
  authenticated: boolean;
  booting: boolean;
  isDesktop: boolean;
  mobileNav: "home" | "dms" | "more" | null;
  peekRoom: string;
  joinRoute: boolean;
  admissionRoute: boolean;
  profileRoute: boolean;
  preferencesRoute: boolean;
  settingsRoute: boolean;
  channelsRoute: boolean;
  invitationsRoute: boolean;
  ircRoute: boolean;
  agentsRoute: boolean;
  adminRoute: boolean;
  activeChannelArchived(): boolean;
};

export type PageName = "admin" | "agents" | "channels" | "invitations" | "settings" | "irc" | "preferences" | "profile";

const TITLES: Record<PageName, string> = {
  admin: "Admin", agents: "Agents", channels: "Create channel", invitations: "People", settings: "Devices", irc: "IRC clients", preferences: "Preferences", profile: "Profile",
};
const ICONS: Record<PageName, string> = {
  admin: "user-star", agents: "bot", channels: "hash", invitations: "user-plus", settings: "smartphone", irc: "terminal", preferences: "settings", profile: "user",
};

export function createView(ui: ViewState) {
  return {

    get inSettings(): boolean {
      return ui.profileRoute || ui.preferencesRoute || ui.settingsRoute || ui.invitationsRoute || ui.ircRoute || ui.agentsRoute || ui.adminRoute;
    },

    get onPage(): boolean {
      return this.inSettings || ui.channelsRoute;
    },

    get routed(): boolean {
      return this.onPage || ui.joinRoute || ui.admissionRoute;
    },
    get isProfile(): boolean { return ui.profileRoute; },
    get isSettings(): boolean { return ui.settingsRoute; },

    get page(): PageName | null {
      if (ui.adminRoute) return "admin";
      if (ui.agentsRoute) return "agents";
      if (ui.channelsRoute) return "channels";
      if (ui.invitationsRoute) return "invitations";
      if (ui.settingsRoute) return "settings";
      if (ui.ircRoute) return "irc";
      if (ui.preferencesRoute) return "preferences";
      if (ui.profileRoute || this.onPage) return "profile";
      return null;
    },
    get pageTitle(): string { return TITLES[this.page ?? "profile"]; },
    get pageIcon(): string { return ICONS[this.page ?? "profile"]; },

    get inConversation(): boolean {
      return !this.onPage && (ui.isDesktop || ui.mobileNav === null);
    },
    get showsHeader(): boolean {
      return !ui.booting && (ui.authenticated || !!ui.peekRoom) && !ui.joinRoute && (ui.isDesktop || (ui.mobileNav === null && !this.onPage));
    },
    get showsRoomTitle(): boolean { return !this.onPage; },
    get showsTranscript(): boolean {
      return (ui.authenticated || !!ui.peekRoom) && this.inConversation;
    },
    get showsArchivedNotice(): boolean {
      return ui.authenticated && ui.activeChannelArchived() && this.inConversation;
    },
    get showsComposer(): boolean {
      return ui.authenticated && this.inConversation && !ui.activeChannelArchived();
    },

    get composerSpace(): boolean {
      return ui.authenticated && this.inConversation;
    },

    get showsTabBar(): boolean {
      return !!ui.mobileNav || this.onPage;
    },
  };
}
