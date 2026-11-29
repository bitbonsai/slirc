// Calls in DMs: /call posts one plain link to a room on an outside provider. Slirc keeps no call
// state and carries no media; the server stores only which provider the instance uses.

export interface CallProviderPreset {
  id: CallProviderId;
  label: string;
  note: string;
  /** "" for custom (the admin's URL) and off. */
  template: string;
  recommended?: boolean;
  /** Peer-to-peer: audio and video go straight between people. "pair": only while two are in the call. */
  p2p?: boolean | "pair";
  /** The provider lets other sites frame it, so the call opens in Slirc's call panel. */
  framable?: boolean;
}

export type CallProviderId = "mirotalk" | "jitsi-ffmuc" | "livekit" | "google-meet" | "custom" | "off";

export const CALL_PROVIDERS: readonly CallProviderPreset[] = [
  { id: "mirotalk", label: "MiroTalk P2P", note: "Peer-to-peer, open source, no login", template: "https://p2p.mirotalk.com/join/{room}", recommended: true, p2p: true, framable: true },
  { id: "jitsi-ffmuc", label: "Freifunk Jitsi", note: "EU community Jitsi, no login", template: "https://meet.ffmuc.net/{room}", p2p: "pair" },
  { id: "livekit", label: "LiveKit Meet", note: "Open source WebRTC", template: "https://meet.livekit.io/rooms/{room}", framable: true },
  { id: "google-meet", label: "Google Meet", note: "Opens a new Meet room", template: "https://meet.google.com/new" },
  { id: "custom", label: "Custom URL", note: "", template: "" },
  { id: "off", label: "Off", note: "", template: "" },
];

// Checked from response headers: MiroTalk sends X-Frame-Options ALLOWALL and LiveKit Meet sends
// nothing. Freifunk Jitsi limits frame-ancestors to its own hosts and Google Meet sends SAMEORIGIN, so
// those, and custom URLs, open in a new tab. The CSP's frame-src and the Mac app's camera and mic
// permission read this list.
export const FRAMABLE_CALL_ORIGINS: readonly string[] = CALL_PROVIDERS.filter((item) => item.framable).map((item) => new URL(item.template).origin);

// True when a call link opens in the call panel, false when it opens in a new tab. Decided by the
// link's origin, so a link posted before the admin switched providers still opens the right way.
export function callOpensInPanel(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" && !parsed.username && !parsed.password && FRAMABLE_CALL_ORIGINS.includes(parsed.origin);
  } catch { return false; }
}

// The posted line from callMessage, read back so the transcript can show it as a call card.
export function parseCallMessage(text: string): { topic: string; url: string } | null {
  const match = /^Started a call(?: \((.{1,100})\))?: (https:\/\/\S+)$/.exec(text.trim());
  return match ? { topic: match[1] ?? "", url: match[2] } : null;
}

export interface CallSettings { provider: CallProviderId; customUrl: string }
export interface CallsConfig { enabled: boolean; provider: CallProviderId; label: string; template: string }

export const DEFAULT_CALL_SETTINGS: CallSettings = { provider: "mirotalk", customUrl: "" };
export const MAX_CUSTOM_CALL_URL = 256;
export const CALLS_OFF: CallsConfig = { enabled: false, provider: "off", label: "Off", template: "" };

const preset = (id: unknown) => CALL_PROVIDERS.find((item) => item.id === id);
const HOST = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/;

// "" when the admin's URL is usable: https only, a plain host name, no user or password, no spaces or
// control characters, at most 256 characters. {room} is optional.
export function customCallUrlError(value: unknown): string {
  const url = typeof value === "string" ? value.trim() : "";
  if (!url) return "Enter the call URL.";
  if (url.length > MAX_CUSTOM_CALL_URL) return `Keep the URL under ${MAX_CUSTOM_CALL_URL} characters.`;
  if (/[\s\x00-\x1f\x7f]/.test(url)) return "The URL can't contain spaces.";
  if (!/^https:\/\//i.test(url)) return "The URL must start with https://.";
  let parsed: URL;
  try { parsed = new URL(url); } catch { return "Enter a valid https:// URL."; }
  if (parsed.protocol !== "https:") return "The URL must start with https://.";
  if (parsed.username || parsed.password) return "Leave the user name and password out of the URL.";
  if (!HOST.test(parsed.hostname)) return "Enter a valid host name.";
  return "";
}

// Whatever is stored or sent, as settings the app can use. A bad value falls back to the default.
export function cleanCallSettings(value: unknown): CallSettings {
  const raw = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
  const found = preset(raw.provider);
  if (!found) return { ...DEFAULT_CALL_SETTINGS };
  if (found.id !== "custom") return { provider: found.id, customUrl: "" };
  const customUrl = typeof raw.customUrl === "string" ? raw.customUrl.trim() : "";
  return customCallUrlError(customUrl) ? { ...DEFAULT_CALL_SETTINGS } : { provider: "custom", customUrl };
}

// What /auth/me tells the client.
export function callsConfig(settings: CallSettings): CallsConfig {
  const found = preset(settings.provider);
  if (!found || found.id === "off") return { ...CALLS_OFF };
  const template = found.id === "custom" ? settings.customUrl : found.template;
  if (!template) return { ...CALLS_OFF };
  return { enabled: true, provider: found.id, label: found.label, template };
}

// The client's copy of the /auth/me field. Anything odd turns calls off rather than opening a bad link.
export function cleanCallsConfig(value: unknown): CallsConfig {
  const raw = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
  const found = preset(raw.provider);
  const template = typeof raw.template === "string" ? raw.template : "";
  if (raw.enabled !== true || !found || found.id === "off" || customCallUrlError(template)) return { ...CALLS_OFF };
  return { enabled: true, provider: found.id, label: typeof raw.label === "string" ? raw.label : found.label, template };
}

// `<workspace>-dm-<8 hex>`. Only the workspace name and randomness go in: never a nick, so the
// provider's address bar and logs don't learn who is talking.
export function callRoom(workspace: string, hex: string): string {
  const slug = workspace.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/-+/g, "-").replace(/^-+|-+$/g, "").slice(0, 50).replace(/-+$/, "") || "slirc";
  const tail = hex.toLowerCase().replace(/[^a-f0-9]/g, "").slice(0, 8).padEnd(8, "0");
  return `${slug}-dm-${tail}`;
}

export function callUrl(template: string, room: string): string {
  return template.includes("{room}") ? template.split("{room}").join(encodeURIComponent(room)) : template;
}

export function callMessage(url: string, topic = ""): string {
  const clean = topic.replace(/[\x00-\x1f\x7f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 100);
  return clean ? `Started a call (${clean}): ${url}` : `Started a call: ${url}`;
}

export type CallPlace = "dm" | "group" | "channel" | "agent" | "none";

// What /call and the header button do: a notice to show, or the link to open and the line to post.
export function startCall(calls: CallsConfig, place: CallPlace, workspace: string, hex: string, topic = ""): { notice: string } | { url: string; text: string } {
  if (!calls.enabled) return { notice: "Calls are turned off for this instance." };
  if (place === "agent") return { notice: "Agents can't take calls." };
  if (place !== "dm" && place !== "group") return { notice: "Calls are only available in DMs." };
  const url = callUrl(calls.template, callRoom(workspace, hex));
  return { url, text: callMessage(url, topic) };
}
