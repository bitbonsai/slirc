import type { CapacitorConfig } from "@capacitor/cli";
import { existsSync, readFileSync } from "node:fs";
import { hostsPath, hostsScript } from "./hosts";

// The shell bundles only the workspace picker in www/. Once a workspace is verified via
// /api/version and chosen, the picker hands it to SlircShell.openWorkspace, which tracks that
// workspace's origin and loads it in the web view. server.allowNavigation stays empty so
// Capacitor never lets arbitrary external links stay in-app; SlircShellPlugin.shouldOverrideLoad
// allows navigation only within the active workspace's origin, and everything else opens in Safari.
//
// The picker reads window.SLIRC_HOSTS from www/hosts.js, which `bun run sync` writes first. A plain
// cap command after a fresh clone or a change to SLIRC_DEV_HOST stops here instead of shipping a
// stale hosts.js or a dev host the Release guard can't see.
if (!existsSync(hostsPath) || readFileSync(hostsPath, "utf8") !== hostsScript) {
  throw new Error("www/hosts.js is missing or out of date. Run `bun run sync` in native/ instead of cap sync.");
}

const config: CapacitorConfig = {
  appId: process.env.SLIRC_APP_ID || process.env.SLIRC_IOS_APP_ID || "org.slirc.app",
  appName: "Slirc",
  webDir: "www",
  server: {
    allowNavigation: [],
    // Shown when a page fails to load, such as a saved workspace that is unreachable.
    errorPath: "unreachable.html",
  },
  android: {
    // Allow mixed content only? No — workspaces are always https. Keep defaults strict.
    allowMixedContent: false,
  },
  ios: {
    contentInset: "never",
    // Off: AppDelegate stays the notification delegate, so a tapped push opens its own workspace.
    // On, Capacitor's router takes that role when the bridge loads and drops every tap, since no
    // push plugin is installed here.
    handleApplicationNotifications: false,
  },
  plugins: {
    // Off: BridgeViewController's start cover is the one overlay, so the plugin adds no second one.
    SplashScreen: { launchShowDuration: 0 },
  },
};

export default config;
