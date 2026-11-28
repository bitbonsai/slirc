import { db } from "./db.ts";
import { callsConfig, cleanCallSettings, customCallUrlError, CALL_PROVIDERS, type CallSettings, type CallsConfig } from "../shared/calls.ts";

// The instance's call provider, one JSON row in meta. Unset means MiroTalk P2P.
const KEY = "calls";

export function callSettings(): CallSettings {
  const row = db.query("SELECT value FROM meta WHERE key = ?").get(KEY) as { value: string } | null;
  if (!row) return cleanCallSettings(null);
  try { return cleanCallSettings(JSON.parse(row.value)); } catch { return cleanCallSettings(null); }
}

export function instanceCalls(): CallsConfig {
  return callsConfig(callSettings());
}

export function saveCallSettings(body: unknown): { error: string } | { calls: CallsConfig } {
  const raw = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  if (!CALL_PROVIDERS.some((item) => item.id === raw.provider)) return { error: "Pick a call provider." };
  if (raw.provider === "custom") {
    const error = customCallUrlError(raw.customUrl);
    if (error) return { error };
  }
  const settings = cleanCallSettings(raw);
  db.query("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(KEY, JSON.stringify(settings));
  return { calls: callsConfig(settings) };
}
