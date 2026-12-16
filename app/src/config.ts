import { HELPER_NICKS, RETIRED_HELPER_NICKS } from "../shared/service-bots.ts";

export type SlircMode = "private_workspace" | "public_playground";

export function slircMode(): SlircMode {
  const raw = process.env.SLIRC_MODE;
  if (raw === undefined) return "private_workspace";
  const mode = raw.trim();
  if (mode === "private_workspace" || mode === "public_playground") return mode;
  throw new Error(`SLIRC_MODE must be private_workspace or public_playground, got "${raw}"`);
}

export type BrandKind = "org" | "app";
export function brandKind(): BrandKind {
  const raw = process.env.SLIRC_BRAND;
  if (raw === undefined) return "org";
  const brand = raw.trim().toLowerCase();
  if (brand === "slirc.app" || brand === "app") return "app";
  if (brand === "slirc.org" || brand === "org") return "org";
  throw new Error(`SLIRC_BRAND must be slirc.org, org, slirc.app, or app, got "${raw}"`);
}

export function configuredOwnerNick(env: NodeJS.ProcessEnv = process.env): string {
  const nick = (env.OWNER_NICK || env.ADMIN_NICK || "").trim().toLowerCase();
  if (!nick) throw new Error("OWNER_NICK required");
  return nick;
}

export function configuredOpenChannels(raw: string | undefined, mode: SlircMode = slircMode()): string[] {
  const channels = (raw || "").split(",").map((channel) => channel.trim().toLowerCase()).filter(Boolean);
  if (mode === "private_workspace" && channels.length) {
    throw new Error(`OPEN_CHANNELS must be empty in private_workspace mode, got ${channels.join(",")}`);
  }
  return channels;
}

export const DEFAULT_EMOJI_BUDGET_BYTES = 100 * 1024 * 1024;
export function emojiBudgetBytes(): number {
  const raw = (process.env.SLIRC_EMOJI_BUDGET_BYTES || "").trim();
  if (!raw) return DEFAULT_EMOJI_BUDGET_BYTES;
  const bytes = Number(raw);
  if (!/^[0-9]+$/.test(raw) || !Number.isSafeInteger(bytes) || bytes < 1) {
    throw new Error(`SLIRC_EMOJI_BUDGET_BYTES must be a positive whole number of bytes, got "${process.env.SLIRC_EMOJI_BUDGET_BYTES}"`);
  }
  return bytes;
}

export function localDevLinks(): boolean {
  const origin = process.env.APP_ORIGIN || "";
  return process.env.MAGIC_LINK_LOG === "true" && (origin.startsWith("http://")
    || (origin.startsWith("https://") && process.env.SLIRC_DEV_PROFILE === "slirc2"));
}

export function ergoOperUser(): string {
  const user = process.env.ERGO_OPER_USER?.trim();
  if (!user) throw new Error("ERGO_OPER_USER required");
  return user;
}

export function enabledHelpers(): string[] {
  if (process.env.SLIRC_HELPERS_ENABLED === "false") return [];
  const raw = (process.env.SLIRC_HELPERS || "").trim();
  if (!raw) return [...HELPER_NICKS];
  const names = raw.split(",").map((name) => name.trim().toLowerCase()).filter(Boolean);
  const unknown = names.filter((name) => !(HELPER_NICKS as readonly string[]).includes(name) && !RETIRED_HELPER_NICKS.includes(name));
  if (unknown.length) throw new Error(`SLIRC_HELPERS names unknown helpers: ${unknown.join(",")}. Known: ${HELPER_NICKS.join(",")}`);
  return HELPER_NICKS.filter((nick) => names.includes(nick));
}

export function inactiveHelper(nick: string | null | undefined): boolean {
  const key = (nick || "").toLowerCase();
  return ((HELPER_NICKS as readonly string[]).includes(key) || RETIRED_HELPER_NICKS.includes(key)) && !enabledHelpers().includes(key);
}

export type ApnsConfig = { key: string; keyId: string; teamId: string; topic: string };
export function apnsConfig(env: NodeJS.ProcessEnv = process.env): ApnsConfig | null {
  const key = (env.APNS_KEY || "").replace(/\\n/g, "\n").trim();
  const keyId = (env.APNS_KEY_ID || "").trim();
  const teamId = (env.APNS_TEAM_ID || "").trim();
  const topic = (env.APNS_TOPIC || "").trim();
  if (!key.includes("PRIVATE KEY") || !keyId || !teamId || !topic) return null;
  return { key, keyId, teamId, topic };
}

export type FcmConfig = { projectId: string; clientEmail: string; privateKey: string };
export function fcmConfig(env: NodeJS.ProcessEnv = process.env): FcmConfig | null {
  const rawJson = (env.FCM_SERVICE_ACCOUNT_JSON || "").trim();
  if (rawJson) {
    try {
      const parsed = JSON.parse(rawJson) as Record<string, unknown>;
      const projectId = typeof parsed.project_id === "string" ? parsed.project_id.trim() : "";
      const clientEmail = typeof parsed.client_email === "string" ? parsed.client_email.trim() : "";
      const privateKey = typeof parsed.private_key === "string" ? parsed.private_key.replace(/\\n/g, "\n").trim() : "";
      if (projectId && clientEmail && privateKey.includes("PRIVATE KEY")) return { projectId, clientEmail, privateKey };
    } catch {}
  }
  const projectId = (env.FCM_PROJECT_ID || "").trim();
  const clientEmail = (env.FCM_CLIENT_EMAIL || "").trim();
  const privateKey = (env.FCM_PRIVATE_KEY || "").replace(/\\n/g, "\n").trim();
  if (!projectId || !clientEmail || !privateKey.includes("PRIVATE KEY")) return null;
  return { projectId, clientEmail, privateKey };
}

export function contactHelpers(): string[] {
  return enabledHelpers().filter((nick) => nick === "help" || nick === "remind");
}

export function contactEmail(env: NodeJS.ProcessEnv = process.env): string | null {
  const value = env.SLIRC_CONTACT_EMAIL?.trim() || "";
  return /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]{2,}$/.test(value) ? value : null;
}
