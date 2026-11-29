// A link inside message text that points at an image opens the lightbox; any other link keeps its
// new-tab target.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createMediaView } from "@client/media-view.ts";
import { linkLightboxMedia } from "@client/media.ts";

const ORIGIN = "https://chat.example.test";

let realDocument: unknown;
beforeEach(() => {
  realDocument = (globalThis as { document?: unknown }).document;
  (globalThis as { document?: unknown }).document = { querySelector: () => null };
});
afterEach(() => { (globalThis as { document?: unknown }).document = realDocument; });

describe("links to media", () => {
  test("image uploads, Giphy media and confirmed images open the lightbox", () => {
    expect(linkLightboxMedia(`${ORIGIN}/uploads/abc123?type=image`, ORIGIN, undefined)).toMatchObject({ kind: "image", href: `${ORIGIN}/uploads/abc123?type=image` });
    expect(linkLightboxMedia("/uploads/abc123", ORIGIN, undefined)).toMatchObject({ kind: "image", href: `${ORIGIN}/uploads/abc123?type=image` });
    expect(linkLightboxMedia("https://media.giphy.com/media/x/giphy.gif", ORIGIN, undefined)).toMatchObject({ kind: "giphy" });
    expect(linkLightboxMedia("https://example.com/cat.png", ORIGIN, "image")).toMatchObject({ kind: "image" });
  });

  test("pages, videos and unconfirmed URLs stay links", () => {
    expect(linkLightboxMedia(`${ORIGIN}/uploads/abc123?type=video`, ORIGIN, undefined)).toBeNull();
    expect(linkLightboxMedia("https://giphy.com/gifs/cat-x", ORIGIN, undefined)).toBeNull();
    expect(linkLightboxMedia("http://media.giphy.com/media/x/giphy.gif", ORIGIN, undefined)).toBeNull();
    expect(linkLightboxMedia("https://example.com/cat.png", ORIGIN, undefined)).toBeNull();
    expect(linkLightboxMedia("https://other.test/uploads/abc123", ORIGIN, undefined)).toBeNull();
    expect(linkLightboxMedia("https://example.com/post", ORIGIN, "link")).toBeNull();
  });

  test("openLinkMedia opens the lightbox only for media", () => {
    const view = createMediaView((value) => value, {
      core: { embeds: {} } as never, nextTick: async () => {}, openPopup: () => {}, origin: ORIGIN,
      session: { scope: () => null } as never,
    });
    expect(view.openLinkMedia("https://example.com/post")).toBe(false);
    expect(view.lightbox).toBeNull();
    expect(view.openLinkMedia(`${ORIGIN}/uploads/abc123`)).toBe(true);
    expect(view.lightbox).toMatchObject({ kind: "image", src: `${ORIGIN}/uploads/abc123?type=image` });
  });

  test("message links keep a new-tab target with noopener", async () => {
    const segment = await Bun.file(new URL("../partials/message-segment.html", import.meta.url)).text();
    expect(segment).toContain('class="message-link"');
    expect(segment).toMatch(/class="message-link"[^>]*target="_blank" rel="noopener noreferrer"/);
    expect(segment).toContain("mediaView.openLinkMedia(segment.href)");
  });
});
