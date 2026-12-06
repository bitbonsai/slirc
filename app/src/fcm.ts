// Android push through Firebase Cloud Messaging HTTP v1, authenticated with a Google service
// account key from fcmConfig(). Uses data-only messages so SlircMessagingService controls
// foreground suppression and notification tap routing.
import { createHash, createPrivateKey, sign } from "node:crypto";
import { fcmConfig, type FcmConfig } from "./config.ts";

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const FCM_SCOPE = "https://www.googleapis.com/auth/firebase.messaging";

export function isFcmToken(value: unknown): value is string {
  return typeof value === "string" && value.length >= 32 && value.length <= 512 && /^[\x21-\x7e]+$/.test(value);
}

export function fcmJwt(config: FcmConfig, now = Date.now()): string {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const iat = Math.floor(now / 1000);
  const unsigned = `${part({ alg: "RS256", typ: "JWT" })}.${part({
    iss: config.clientEmail,
    scope: FCM_SCOPE,
    aud: TOKEN_URL,
    iat,
    exp: iat + 3600,
  })}`;
  const signature = sign("RSA-SHA256", Buffer.from(unsigned), createPrivateKey(config.privateKey)).toString("base64url");
  return `${unsigned}.${signature}`;
}

let cachedToken: { value: string; expiresAt: number; clientEmail: string } | null = null;
async function accessToken(config: FcmConfig, fetchFn: typeof fetch = fetch): Promise<string> {
  const now = Date.now();
  if (cachedToken && cachedToken.clientEmail === config.clientEmail && now < cachedToken.expiresAt) {
    return cachedToken.value;
  }
  const body = new URLSearchParams({
    grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
    assertion: fcmJwt(config, now),
  });
  const response = await fetchFn(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: body.toString(),
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error(`FCM OAuth failed (${response.status})`);
  const data = (await response.json()) as { access_token?: string; expires_in?: number };
  if (!data.access_token) throw new Error("FCM OAuth returned no access_token");
  const ttlMs = Math.max(60, (Number(data.expires_in) || 3600) - 300) * 1000;
  cachedToken = { value: data.access_token, expiresAt: now + ttlMs, clientEmail: config.clientEmail };
  return data.access_token;
}

export function fcmPayload(note: { title: string; subtitle?: string; body: string; url: string; origin: string; thread: string }, collapse: string) {
  const title = note.subtitle?.trim() ? `${note.title.slice(0, 150)} · ${note.subtitle.trim().slice(0, 40)}` : note.title.slice(0, 200);
  const body = note.body.length > 1000 ? note.body.slice(0, 1000) + "…" : note.body;
  return {
    data: {
      title,
      body,
      url: note.url || "/",
      origin: note.origin || "",
      thread: note.thread || "",
    },
    android: {
      priority: "HIGH",
      collapse_key: createHash("sha256").update(collapse).digest("hex").slice(0, 32),
    },
  };
}

export function deadFcmToken(status: number, reason: string): boolean {
  return status === 404 || reason === "UNREGISTERED" || (status === 400 && reason === "INVALID_ARGUMENT");
}

export async function sendFcm(
  token: string,
  payload: ReturnType<typeof fcmPayload>,
  config: FcmConfig | null = fcmConfig(),
  fetchFn: typeof fetch = fetch,
): Promise<{ status: number; reason: string }> {
  if (!config) return { status: 0, reason: "not configured" };
  try {
    const bearer = await accessToken(config, fetchFn);
    const response = await fetchFn(`https://fcm.googleapis.com/v1/projects/${encodeURIComponent(config.projectId)}/messages:send`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${bearer}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ message: { token, ...payload } }),
      signal: AbortSignal.timeout(10_000),
    });
    if (response.ok) return { status: response.status, reason: "" };
    const text = await response.text().catch(() => "");
    let reason = "";
    try {
      const parsed = JSON.parse(text) as { error?: { status?: string; details?: Array<{ errorCode?: string }> } };
      reason = parsed.error?.details?.find((d) => d.errorCode)?.errorCode || parsed.error?.status || "";
    } catch {}
    return { status: response.status, reason };
  } catch (error) {
    return { status: 0, reason: error instanceof Error ? error.message : "send failed" };
  }
}
