import { describe, expect, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";
import { fcmConfig } from "../src/config.ts";
import { deadFcmToken, fcmJwt, fcmPayload, isFcmToken, sendFcm } from "../src/fcm.ts";

const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const pem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();

describe("fcm", () => {
  test("fcmConfig reads FCM_SERVICE_ACCOUNT_JSON or split env vars", () => {
    expect(fcmConfig({})).toBeNull();
    const json = JSON.stringify({ project_id: "slirc-prod", client_email: "bot@slirc.iam.gserviceaccount.com", private_key: pem });
    expect(fcmConfig({ FCM_SERVICE_ACCOUNT_JSON: json })).toEqual({
      projectId: "slirc-prod",
      clientEmail: "bot@slirc.iam.gserviceaccount.com",
      privateKey: pem.trim(),
    });
    expect(fcmConfig({
      FCM_PROJECT_ID: "slirc-prod",
      FCM_CLIENT_EMAIL: "bot@slirc.iam.gserviceaccount.com",
      FCM_PRIVATE_KEY: pem.replace(/\n/g, "\\n"),
    })).toEqual({
      projectId: "slirc-prod",
      clientEmail: "bot@slirc.iam.gserviceaccount.com",
      privateKey: pem.trim(),
    });
  });

  test("isFcmToken accepts valid tokens and rejects short or whitespace strings", () => {
    expect(isFcmToken("cXyZ_0123456789:APA91bHun4MxP5egoKMwt2KZFBaFUH-1RYqx")).toBe(true);
    expect(isFcmToken("short")).toBe(false);
    expect(isFcmToken("a".repeat(40) + " with space")).toBe(false);
    expect(isFcmToken(null)).toBe(false);
  });

  test("fcmPayload builds a data-only high-priority message with collapse key", () => {
    const payload = fcmPayload({
      title: "ada in #general",
      subtitle: "team.slirc.app",
      body: "hello",
      url: "/#general",
      origin: "https://team.slirc.app",
      thread: "#general",
    }, "#general");
    expect(payload.data.title).toBe("ada in #general · team.slirc.app");
    expect(payload.data.body).toBe("hello");
    expect(payload.data.url).toBe("/#general");
    expect(payload.data.origin).toBe("https://team.slirc.app");
    expect(payload.android.priority).toBe("HIGH");
    expect(payload.android.collapse_key).toMatch(/^[0-9a-f]{32}$/);
  });

  test("deadFcmToken identifies permanent token errors", () => {
    expect(deadFcmToken(404, "UNREGISTERED")).toBe(true);
    expect(deadFcmToken(400, "INVALID_ARGUMENT")).toBe(true);
    expect(deadFcmToken(500, "INTERNAL")).toBe(false);
  });

  test("fcmJwt signs RS256 assertion and sendFcm posts to FCM HTTP v1", async () => {
    const config = { projectId: "slirc-test", clientEmail: "fcm@slirc.iam.gserviceaccount.com", privateKey: pem };
    const jwt = fcmJwt(config);
    expect(jwt.split(".")).toHaveLength(3);

    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const mockFetch = (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init });
      if (String(url).includes("oauth2.googleapis.com")) {
        return Response.json({ access_token: "ya29.mock-token", expires_in: 3600 });
      }
      return Response.json({ name: "projects/slirc-test/messages/123" }, { status: 200 });
    }) as typeof fetch;

    const payload = fcmPayload({ title: "ada", body: "hi", url: "/#general", origin: "https://team.slirc.app", thread: "#general" }, "#general");
    const result = await sendFcm("cXyZ_0123456789:APA91bHun4MxP5egoKMwt2KZFBaFUH-1RYqx", payload, config, mockFetch);
    expect(result).toEqual({ status: 200, reason: "" });
    expect(calls.some((c) => c.url.includes("fcm.googleapis.com/v1/projects/slirc-test/messages:send"))).toBe(true);
  });
});
