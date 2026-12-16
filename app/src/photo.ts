import type { ContentfulStatusCode } from "hono/utils/http-status";
import { db } from "./db.ts";
import { peekable } from "./peek.ts";
import { channelInfo, isMember, isOpenChannel, normalized } from "./rooms.ts";

export const IMAGE_LIMITS = {
  maxOriginalBytes: 12 * 1024 * 1024,

  maxPixels: 50_000_000,
  maxEdge: 1600,
  quality: 82,
  fallbackQuality: 55,
  maxOutputBytes: 4 * 1024 * 1024,

  maxConcurrentDecodes: 1,
} as const;

export const UPLOAD_LIMITS = {
  maxConcurrentUploads: 2,
  bodyReadTimeoutMs: 30_000,
};

let activeUploads = 0;

export async function withUploadSlot<T>(work: (signal: AbortSignal) => Promise<T>): Promise<T> {
  if (activeUploads >= UPLOAD_LIMITS.maxConcurrentUploads) {
    throw new PhotoError(503, "Uploads are busy. Try again in a moment.");
  }
  activeUploads += 1;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), UPLOAD_LIMITS.bodyReadTimeoutMs);
  try {
    return await work(controller.signal);
  } finally {
    clearTimeout(timer);
    activeUploads -= 1;
  }
}

export class PhotoError extends Error {
  status: ContentfulStatusCode;
  constructor(status: ContentfulStatusCode, message: string) {
    super(message);
    this.status = status;
  }
}

let activeDecodes = 0;

const decodeTurns: (() => void)[] = [];
export async function withDecodeTurn<T>(work: () => Promise<T>): Promise<T> {
  while (activeDecodes >= IMAGE_LIMITS.maxConcurrentDecodes) await new Promise<void>((resolve) => decodeTurns.push(resolve));
  activeDecodes += 1;
  try {
    return await work();
  } finally {
    activeDecodes -= 1;
    decodeTurns.shift()?.();
  }
}

async function withDecodeSlot<T>(work: () => Promise<T>): Promise<T> {
  if (activeDecodes >= IMAGE_LIMITS.maxConcurrentDecodes) {
    throw new PhotoError(503, "Image processing is busy. Try again in a moment.");
  }
  activeDecodes += 1;
  try {
    return await work();
  } finally {
    activeDecodes -= 1;
    decodeTurns.shift()?.();
  }
}

function startsWith(bytes: Uint8Array, text: string): boolean {
  if (bytes.length < text.length) return false;
  for (let i = 0; i < text.length; i++) if (bytes[i] !== text.charCodeAt(i)) return false;
  return true;
}

function pngAnimated(bytes: Uint8Array, view: DataView): boolean {
  let offset = 8;
  while (offset + 8 <= bytes.length) {
    const length = view.getUint32(offset);
    const type = String.fromCharCode(bytes[offset + 4], bytes[offset + 5], bytes[offset + 6], bytes[offset + 7]);
    if (type === "acTL" || type === "fcTL" || type === "fdAT") return true;
    if (type === "IEND") return false;
    const next = offset + 12 + length;
    if (next <= offset) return false;
    offset = next;
  }
  return false;
}

function webpAnimated(bytes: Uint8Array, view: DataView): boolean {
  let offset = 12;
  while (offset + 8 <= bytes.length) {
    const type = String.fromCharCode(bytes[offset], bytes[offset + 1], bytes[offset + 2], bytes[offset + 3]);
    const size = view.getUint32(offset + 4, true);
    if (type === "ANIM" || type === "ANMF") return true;
    if (type === "VP8X" && (bytes[offset + 8] & 0x02) !== 0) return true;
    const next = offset + 8 + size + (size & 1);
    if (next <= offset) return false;
    offset = next;
  }
  return false;
}

function hasAnimationMarker(bytes: Uint8Array): boolean {
  if (bytes.length < 12) return false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes[0] === 0x89 && startsWith(bytes.subarray(1), "PNG")) return pngAnimated(bytes, view);
  if (startsWith(bytes, "RIFF") && startsWith(bytes.subarray(8), "WEBP")) return webpAnimated(bytes, view);
  return false;
}

export const ANIMATED_EMOJI_LIMITS = { maxBytes: 128 * 1024, maxEdge: 128, maxFrames: 50 } as const;

type AnimatedEmoji = { mime: "image/gif" | "image/png" | "image/webp"; width: number; height: number; frames: number };

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function gifFrames(bytes: Uint8Array): number {
  if (bytes.length < 13) return -1;
  let offset = 13;
  if (bytes[10] & 0x80) offset += 3 * (1 << ((bytes[10] & 0x07) + 1));
  const skipSubBlocks = () => {
    while (offset < bytes.length) {
      const size = bytes[offset];
      offset += 1 + size;
      if (size === 0) return true;
    }
    return false;
  };
  let frames = 0;
  while (offset < bytes.length) {
    const block = bytes[offset];
    if (block === 0x3b) return frames;
    if (block === 0x21) {
      offset += 2;
      if (!skipSubBlocks()) return -1;
    } else if (block === 0x2c) {
      frames += 1;
      if (frames > ANIMATED_EMOJI_LIMITS.maxFrames) return frames;
      if (offset + 11 > bytes.length) return -1;
      const packed = bytes[offset + 9];
      offset += 10;
      if (packed & 0x80) offset += 3 * (1 << ((packed & 0x07) + 1));
      offset += 1;
      if (!skipSubBlocks()) return -1;
    } else {
      return -1;
    }
  }

  return frames;
}

function countPngChunks(bytes: Uint8Array, view: DataView, wanted: string): number {
  let offset = 8;
  let count = 0;
  while (offset + 8 <= bytes.length) {
    const type = String.fromCharCode(bytes[offset + 4], bytes[offset + 5], bytes[offset + 6], bytes[offset + 7]);
    if (type === wanted) count += 1;
    if (type === "IEND") break;
    const next = offset + 12 + view.getUint32(offset);
    if (next <= offset) break;
    offset = next;
  }
  return count;
}

function countWebpChunks(bytes: Uint8Array, view: DataView, wanted: string): number {
  let offset = 12;
  let count = 0;
  while (offset + 8 <= bytes.length) {
    const type = String.fromCharCode(bytes[offset], bytes[offset + 1], bytes[offset + 2], bytes[offset + 3]);
    if (type === wanted) count += 1;
    const size = view.getUint32(offset + 4, true);
    const next = offset + 8 + size + (size & 1);
    if (next <= offset) break;
    offset = next;
  }
  return count;
}

export function sniffAnimatedEmoji(bytes: Uint8Array): AnimatedEmoji {
  if (bytes.byteLength === 0) throw new PhotoError(400, "The image is empty.");
  if (bytes.byteLength > ANIMATED_EMOJI_LIMITS.maxBytes) throw new PhotoError(413, "Animated emoji must be under 128 KB.");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let found: AnimatedEmoji | null = null;
  if ((startsWith(bytes, "GIF87a") || startsWith(bytes, "GIF89a")) && bytes.length >= 13) {

    found = { mime: "image/gif", width: view.getUint16(6, true), height: view.getUint16(8, true), frames: gifFrames(bytes) };
  } else if (bytes.length >= 24 && PNG_SIGNATURE.every((byte, i) => bytes[i] === byte) && startsWith(bytes.subarray(12), "IHDR") && pngAnimated(bytes, view)) {
    found = { mime: "image/png", width: view.getUint32(16), height: view.getUint32(20), frames: countPngChunks(bytes, view, "fcTL") };
  } else if (bytes.length >= 30 && startsWith(bytes, "RIFF") && startsWith(bytes.subarray(8), "WEBP") && startsWith(bytes.subarray(12), "VP8X") && webpAnimated(bytes, view)) {

    found = {
      mime: "image/webp",
      width: 1 + (bytes[24] | (bytes[25] << 8) | (bytes[26] << 16)),
      height: 1 + (bytes[27] | (bytes[28] << 8) | (bytes[29] << 16)),
      frames: countWebpChunks(bytes, view, "ANMF"),
    };
  }
  if (!found) throw new PhotoError(400, "Only animated GIF, PNG, or WebP files go here. Upload a still image as a normal photo first.");
  if (found.width < 1 || found.height < 1 || found.frames < 1) throw new PhotoError(400, "That file is not a readable image.");
  if (found.width > ANIMATED_EMOJI_LIMITS.maxEdge || found.height > ANIMATED_EMOJI_LIMITS.maxEdge) {
    throw new PhotoError(413, "Animated emoji must be at most 128×128 pixels.");
  }
  if (found.frames > ANIMATED_EMOJI_LIMITS.maxFrames) throw new PhotoError(413, "Animated emoji can have at most 50 frames.");
  return found;
}

function unsupportedMessage(error: unknown): string {
  const code = (error as { code?: string } | null)?.code;
  if (code === "ERR_IMAGE_FORMAT_UNSUPPORTED") {
    return "This image format is not supported on this server. Choose a JPEG, PNG, or WebP.";
  }
  return "That file is not a readable image.";
}

function photoErrorFromDecode(error: unknown): PhotoError {
  if (error instanceof PhotoError) return error;
  if ((error as { code?: string } | null)?.code === "ERR_IMAGE_TOO_MANY_PIXELS") {
    return new PhotoError(413, "That image has too many pixels.");
  }
  return new PhotoError(400, unsupportedMessage(error));
}

type NormalizedImage = { bytes: Uint8Array; mime: "image/webp"; width: number; height: number };

async function encodeWebp(bytes: Uint8Array, quality: number): Promise<{ bytes: Uint8Array; width: number; height: number }> {
  const image = new Bun.Image(bytes, { maxPixels: IMAGE_LIMITS.maxPixels, autoOrient: true });
  const resized = image.resize(IMAGE_LIMITS.maxEdge, IMAGE_LIMITS.maxEdge, { fit: "inside", withoutEnlargement: true });
  const out = new Uint8Array(await resized.webp({ quality }).toBuffer());
  const width = resized.width;
  const height = resized.height;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
    throw new PhotoError(400, "That file is not a readable image.");
  }
  return { bytes: out, width, height };
}

export async function normalizeUploadImage(bytes: Uint8Array): Promise<NormalizedImage> {
  if (bytes.byteLength === 0) throw new PhotoError(400, "The image is empty.");
  if (bytes.byteLength > IMAGE_LIMITS.maxOriginalBytes) {
    throw new PhotoError(413, "Image must be under 12 MB.");
  }
  if (startsWith(bytes, "GIF8")) {
    throw new PhotoError(400, "GIF uploads are not supported. Send a JPEG, PNG, or WebP.");
  }
  if (hasAnimationMarker(bytes)) {
    throw new PhotoError(400, "Animated images are not supported. Send a still JPEG, PNG, or WebP.");
  }

  let format: string;
  try {
    const meta = await withDecodeSlot(() => new Bun.Image(bytes, { maxPixels: IMAGE_LIMITS.maxPixels, autoOrient: true }).metadata());
    format = String(meta.format || "").toLowerCase();
    const width = Number(meta.width);
    const height = Number(meta.height);
    if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
      throw new PhotoError(400, "That file is not a readable image.");
    }
    if (width * height > IMAGE_LIMITS.maxPixels) throw new PhotoError(413, "That image has too many pixels.");
  } catch (error) {
    throw photoErrorFromDecode(error);
  }
  if (!["jpeg", "jpg", "png", "webp"].includes(format)) {
    throw new PhotoError(400, "Unsupported image format. Send a JPEG, PNG, or WebP.");
  }
  let encoded: { bytes: Uint8Array; width: number; height: number };
  try {
    encoded = await withDecodeSlot(() => encodeWebp(bytes, IMAGE_LIMITS.quality));

    if (encoded.bytes.byteLength > IMAGE_LIMITS.maxOutputBytes) {
      encoded = await withDecodeSlot(() => encodeWebp(bytes, IMAGE_LIMITS.fallbackQuality));
    }
  } catch (error) {
    throw photoErrorFromDecode(error);
  }
  if (encoded.bytes.byteLength > IMAGE_LIMITS.maxOutputBytes) {
    throw new PhotoError(413, "That image is too detailed to store. Try a smaller one.");
  }
  return { bytes: encoded.bytes, mime: "image/webp", width: encoded.width, height: encoded.height };
}

export const WORKSPACE_ICON_LIMITS = { maxBytes: 2 * 1024 * 1024, sizes: [64, 256], quality: 85 } as const;

export async function workspaceIconRenditions(bytes: Uint8Array): Promise<{ size: number; bytes: Uint8Array }[]> {
  if (bytes.byteLength === 0) throw new PhotoError(400, "The image is empty.");
  if (bytes.byteLength > WORKSPACE_ICON_LIMITS.maxBytes) throw new PhotoError(413, "The icon must be under 2 MB.");
  if (startsWith(bytes, "GIF8") || hasAnimationMarker(bytes)) throw new PhotoError(400, "Use a still PNG, JPEG or WebP image.");
  let width: number, height: number, format: string;
  try {
    const meta = await withDecodeSlot(() => new Bun.Image(bytes, { maxPixels: IMAGE_LIMITS.maxPixels, autoOrient: true }).metadata());
    format = String(meta.format || "").toLowerCase();
    width = Number(meta.width);
    height = Number(meta.height);
  } catch (error) {
    throw photoErrorFromDecode(error);
  }
  if (!["jpeg", "jpg", "png", "webp"].includes(format)) throw new PhotoError(400, "Use a PNG, JPEG or WebP image.");
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) throw new PhotoError(400, "That file is not a readable image.");
  if (width !== height) throw new PhotoError(400, "Crop the image to a square first.");
  const out: { size: number; bytes: Uint8Array }[] = [];
  try {
    for (const size of WORKSPACE_ICON_LIMITS.sizes) {
      const image = new Bun.Image(bytes, { maxPixels: IMAGE_LIMITS.maxPixels, autoOrient: true }).resize(size, size, { fit: "fill" });
      out.push({ size, bytes: new Uint8Array(await withDecodeSlot(() => image.webp({ quality: WORKSPACE_ICON_LIMITS.quality }).toBuffer())) });
    }
  } catch (error) {
    throw photoErrorFromDecode(error);
  }
  return out;
}

export function canReadUploadChannel(nick: string | null, channel: string): boolean {
  const target = normalized(channel);
  if (!target.startsWith("#")) return false;
  if (peekable(target)) return true;
  if (isOpenChannel(target)) return !!nick;
  return !!nick && isMember(nick, target);
}
