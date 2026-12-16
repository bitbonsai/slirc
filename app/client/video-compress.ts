export const TARGET_LONG_EDGE = 1280;
export const TARGET_SHORT_EDGE = 720;
export const VIDEO_BITRATE = 2_500_000;
export const MAX_FRAME_RATE = 30;

export const SMALL_VIDEO_BYTES = 4 * 1024 * 1024;

export interface VideoFacts { size: number; width: number; height: number; duration: number }

export function videoPlan({ size, width, height, duration }: VideoFacts): { width: number; height: number } | null {
  if (!(width > 0 && height > 0)) return null;
  const long = Math.max(width, height), short = Math.min(width, height);
  const fits = long <= TARGET_LONG_EDGE && short <= TARGET_SHORT_EDGE;
  if (fits && size <= SMALL_VIDEO_BYTES) return null;
  if (fits && duration > 0 && (size * 8) / duration <= VIDEO_BITRATE * 1.25) return null;
  const scale = Math.min(1, TARGET_LONG_EDGE / long, TARGET_SHORT_EDGE / short);
  const even = (value: number) => Math.max(2, Math.round((value * scale) / 2) * 2);
  return { width: even(width), height: even(height) };
}

export type EncodeVideo = (file: Blob, options: { onProgress(fraction: number): void; signal: AbortSignal }) => Promise<Blob | null>;

export function canCompressVideo(scope: { VideoEncoder?: unknown; VideoDecoder?: unknown } = globalThis as never): boolean {
  return typeof scope.VideoEncoder === "function" && typeof scope.VideoDecoder === "function";
}

export function mp4Name(name: string): string {
  return `${(name || "video").replace(/\.[A-Za-z0-9]+$/, "")}.mp4`;
}

export async function compressVideo(
  file: File,
  options: { onProgress(fraction: number): void; signal: AbortSignal; load(): Promise<EncodeVideo>; supported?: boolean },
): Promise<File | null> {
  if (!(options.supported ?? canCompressVideo()) || options.signal.aborted) return null;
  try {
    const encode = await options.load();
    if (options.signal.aborted) return null;
    const out = await encode(file, { onProgress: options.onProgress, signal: options.signal });
    if (!out || options.signal.aborted || out.size === 0 || out.size >= file.size) return null;
    return new File([out], mp4Name(file.name), { type: "video/mp4" });
  } catch {
    return null;
  }
}

export function loadVideoEncoder(): Promise<EncodeVideo> {
  const version = document.querySelector<HTMLMetaElement>('meta[name="slirc-video"]')?.content ?? "";
  const url = `/video-encode.js${/^[a-f0-9]{8}$/.test(version) ? `?v=${version}` : ""}`;
  return import(url).then((module: { encodeVideo: EncodeVideo }) => module.encodeVideo);
}
