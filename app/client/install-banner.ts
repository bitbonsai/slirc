export type InstallEnv = { userAgent: string; maxTouchPoints: number; standalone: boolean; native: boolean };

const DISMISSED = "slirc:install-banner-dismissed";
const RAN_INSTALLED = "slirc:ran-installed";

type Win = {
  navigator?: { userAgent?: string; maxTouchPoints?: number; standalone?: boolean };
  matchMedia?: (query: string) => { matches: boolean };
  __slircNative?: unknown;
  Capacitor?: { isNativePlatform?: () => boolean };
};

export function installEnv(win: Win = globalThis as Win): InstallEnv {
  const nav = win.navigator || {};
  return {
    userAgent: nav.userAgent || "",
    maxTouchPoints: nav.maxTouchPoints || 0,
    standalone: nav.standalone === true || !!win.matchMedia?.("(display-mode: standalone)").matches,

    native: !!win.__slircNative || !!win.Capacitor?.isNativePlatform?.(),
  };
}

export function isPhoneBrowser(env: InstallEnv): boolean {
  return /Android|iPhone|iPod|iPad/.test(env.userAgent) || (/Macintosh/.test(env.userAgent) && env.maxTouchPoints > 1);
}

export function installBannerVisible(env: InstallEnv, storage: Pick<Storage, "getItem" | "setItem"> | undefined = globalThis.localStorage): boolean {
  const installed = env.standalone || env.native;
  try {
    if (installed) { storage?.setItem(RAN_INSTALLED, "1"); return false; }
    if (!isPhoneBrowser(env)) return false;
    return storage?.getItem(DISMISSED) !== "1" && storage?.getItem(RAN_INSTALLED) !== "1";
  } catch {

    return !installed && isPhoneBrowser(env);
  }
}

export function dismissInstallBanner(storage: Pick<Storage, "setItem"> | undefined = globalThis.localStorage): void {
  try { storage?.setItem(DISMISSED, "1"); } catch { }
}
