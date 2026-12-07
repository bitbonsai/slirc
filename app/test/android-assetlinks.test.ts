import "./fixture.ts";
import { describe, expect, test } from "bun:test";
const { androidAssetLinks } = await import("../src/server.ts");

const FP = "AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99";

describe("androidAssetLinks", () => {
  test("returns empty array when unset", () => {
    expect(androidAssetLinks({})).toEqual([]);
  });

  test("parses ANDROID_APP_LINKS entries", () => {
    expect(androidAssetLinks({ ANDROID_APP_LINKS: `org.slirc.app:${FP.toLowerCase()}` })).toEqual([
      {
        relation: ["delegate_permission/common.handle_all_urls"],
        target: {
          namespace: "android_app",
          package_name: "org.slirc.app",
          sha256_cert_fingerprints: [FP],
        },
      },
    ]);
  });

  test("parses ANDROID_PACKAGE_NAME and ANDROID_SHA256_FINGERPRINTS", () => {
    expect(androidAssetLinks({ ANDROID_PACKAGE_NAME: "org.slirc.app", ANDROID_SHA256_FINGERPRINTS: FP })).toEqual([
      {
        relation: ["delegate_permission/common.handle_all_urls"],
        target: {
          namespace: "android_app",
          package_name: "org.slirc.app",
          sha256_cert_fingerprints: [FP],
        },
      },
    ]);
  });

  test("ignores invalid fingerprints", () => {
    expect(androidAssetLinks({ ANDROID_APP_LINKS: "org.slirc.app:not-a-fingerprint" })).toEqual([]);
  });
});
