export type Tab = "home" | "dms" | "more";

export type TabBarState = {
  mobileNav: Tab | null;
  profileRoute: boolean;
  preferencesRoute?: boolean;
  settingsRoute: boolean;
  channelsRoute: boolean;
  invitationsRoute: boolean;
  ircRoute: boolean;
  agentsRoute: boolean;
  adminRoute: boolean;
};

export function tabIsActive(tab: Tab, ui: TabBarState): boolean {
  if (tab !== "more") return ui.mobileNav === tab;
  return ui.mobileNav === "more" || ui.profileRoute || !!ui.preferencesRoute || ui.settingsRoute || ui.channelsRoute
    || ui.invitationsRoute || ui.ircRoute || ui.agentsRoute || ui.adminRoute;
}

type TabBarScope = TabBarState & { openHome(): void; openDms(): void; openMore(): void };

export function tabBarComponent() {
  return {
    isActive(this: TabBarScope, tab: Tab): boolean {
      return tabIsActive(tab, this);
    },
    select(this: TabBarScope, tab: Tab): void {
      if (tab === "home") this.openHome();
      else if (tab === "dms") this.openDms();
      else this.openMore();
    },
  };
}
