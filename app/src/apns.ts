import { connect, type ClientHttp2Session } from "node:http2";
import { createHash, createPrivateKey, sign } from "node:crypto";
import { apnsConfig, type ApnsConfig } from "./config.ts";

export type ApnsEnvironment = "sandbox" | "production";
const HOSTS: Record<ApnsEnvironment, string> = { sandbox: "https://api.sandbox.push.apple.com", production: "https://api.push.apple.com" };

export function isApnsToken(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{64,200}$/i.test(value);
}

export function isApnsEnvironment(value: unknown): value is ApnsEnvironment {
  return value === "sandbox" || value === "production";
}

let cached: { value: string; at: number; keyId: string } | null = null;
export function apnsToken(config: ApnsConfig, now = Date.now()): string {
  if (cached && cached.keyId === config.keyId && now - cached.at < 40 * 60_000 && now >= cached.at) return cached.value;
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const unsigned = `${part({ alg: "ES256", kid: config.keyId })}.${part({ iss: config.teamId, iat: Math.floor(now / 1000) })}`;
  const signature = sign("sha256", Buffer.from(unsigned), { key: createPrivateKey(config.key), dsaEncoding: "ieee-p1363" }).toString("base64url");
  cached = { value: `${unsigned}.${signature}`, at: now, keyId: config.keyId };
  return cached.value;
}

function apnsThreadId(origin: string, thread: string): string {
  const target = thread.trim().toLowerCase();
  let host = "";
  if (origin) {
    try { host = new URL(origin).host.toLowerCase(); } catch {}
  }
  const scoped = host ? (target ? `${host}:${target}` : host) : target;
  return scoped.slice(0, 64);
}

export function apnsPayload(note: { title: string; subtitle?: string; body: string; url: string; origin: string; thread: string }) {
  const subtitle = note.subtitle?.trim().slice(0, 200) || "";
  const body = note.body.length > 1000 ? note.body.slice(0, 1000) + "…" : note.body;
  const alert: { title: string; subtitle?: string; body: string } = {
    title: note.title.slice(0, 200),
    ...(subtitle ? { subtitle } : {}),
    body,
  };
  return { aps: { alert, sound: "default", "thread-id": apnsThreadId(note.origin, note.thread) }, origin: note.origin, url: note.url };
}

export function deadToken(status: number, reason: string): boolean {
  return status === 410 || (status === 400 && (reason === "BadDeviceToken" || reason === "DeviceTokenNotForTopic"));
}

const sessions = new Map<ApnsEnvironment, ClientHttp2Session>();
function session(environment: ApnsEnvironment): ClientHttp2Session {
  const open = sessions.get(environment);
  if (open && !open.closed && !open.destroyed) return open;
  const made = connect(HOSTS[environment]);
  const forget = () => { if (sessions.get(environment) === made) sessions.delete(environment); };
  made.on("error", forget);
  made.on("close", forget);
  made.on("goaway", forget);
  made.unref();
  sessions.set(environment, made);
  return made;
}

export async function sendApns(device: { token: string; environment: ApnsEnvironment }, payload: unknown, collapse: string, config: ApnsConfig | null = apnsConfig()): Promise<{ status: number; reason: string }> {
  if (!config) return { status: 0, reason: "not configured" };
  const request = session(device.environment).request({
    ":method": "POST",
    ":path": `/3/device/${device.token}`,
    authorization: `bearer ${apnsToken(config)}`,
    "apns-topic": config.topic,
    "apns-push-type": "alert",
    "apns-priority": "10",
    "apns-collapse-id": createHash("sha256").update(collapse).digest("hex").slice(0, 32),
  });
  return await new Promise((resolve) => {
    let status = 0, text = "";
    const timer = setTimeout(() => { request.close(); resolve({ status: 0, reason: "timeout" }); }, 10_000);
    request.setEncoding("utf8");
    request.on("response", (headers) => { status = Number(headers[":status"]) || 0; });
    request.on("data", (chunk: string) => { text += chunk; });
    request.on("end", () => {
      clearTimeout(timer);
      let reason = "";
      try { reason = text ? String(JSON.parse(text).reason || "") : ""; } catch {}
      resolve({ status, reason });
    });
    request.on("error", (error) => { clearTimeout(timer); resolve({ status: 0, reason: error.message }); });
    request.end(JSON.stringify(payload));
  });
}
