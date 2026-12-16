import type { ClientDatabase } from "./db.ts";
import type { Outbox } from "./outbox.ts";
import type { MediaDraft, MediaDraftPhoto, QueueText } from "./model.ts";
import { isVideoMime, MAX_IMAGE_BYTES, MAX_VIDEO_BYTES, pickAttachment } from "./media.ts";

export const MAX_PHOTOS = 10;

export function pastedImages(data: Pick<DataTransfer, "files" | "items"> | null | undefined): File[] {
  if (!data) return [];
  const files = [...(data.files ?? [])];
  for (const item of data.items ?? []) {
    if (item.kind !== "file") continue;
    const file = item.getAsFile();
    if (file && !files.includes(file)) files.push(file);
  }
  return files.filter((file) => file.type.startsWith("image/"));
}

export function draftPhotos(draft: MediaDraft | undefined): MediaDraftPhoto[] {
  if (!draft) return [];
  if (draft.photos) return draft.photos;
  if (!draft.bytes || !draft.mime) return [];
  return [{ name: draft.name || "photo", mime: draft.mime, bytes: draft.bytes, ...(draft.uploadedUrl ? { uploadedUrl: draft.uploadedUrl } : {}) }];
}

export function photoMessages(caption: string, urls: readonly string[], validate: (text: string) => void): string[] {
  const whole = [caption, ...urls].filter(Boolean).join("\n");
  try {
    validate(whole);
    return [whole];
  } catch (error) {
    if (urls.length < 2) throw error;
  }
  const split = urls.map((url, index) => (index === 0 ? [caption, url].filter(Boolean).join("\n") : url));
  for (const text of split) validate(text);
  return split;
}

export interface StagedPhoto {
  name: string;
  mime: string;
  bytes: Uint8Array;
  objectUrl: string;
  uploadedUrl?: string;
  width?: number;
  height?: number;
}

export interface StagedMedia {
  revision: string;
  photos: StagedPhoto[];
}

function storedPhotos(photos: readonly StagedPhoto[]): MediaDraftPhoto[] {
  return photos.map(({ name, mime, bytes, uploadedUrl, width, height }) => ({ name, mime, bytes, ...(uploadedUrl ? { uploadedUrl } : {}), ...(width && height ? { width, height } : {}) }));
}

export interface MediaSenderDeps {
  scopeKey(): string | null;
  accountId(): string | null;
  authorAccount(): string | null;
  roomId(): string | null;
  database(): ClientDatabase | null;
  outbox(): Outbox | null;
  isAuthorized(conversationId: string): boolean;
  wireChannel(conversationId: string): string | undefined;
  media(): StagedMedia | null;
  setMedia(media: StagedMedia | null): void;
  busy(): boolean;
  setBusy(value: boolean): void;
  setError(message: string): void;
  revoke(objectUrl: string): void;
  readBytes(file: File): Promise<Uint8Array>;

  compressVideo?(file: File, signal: AbortSignal): Promise<File | null>;

  videoDims?(file: File): Promise<{ width: number; height: number } | null>;

  upload(input: { channel: string; kind: "image" | "video"; mime: string; data: string; accountId: string; width?: number; height?: number }): Promise<string>;
  encode(bytes: Uint8Array): string;
  origin(): string;

  buildQueueText(input: { conversationId: string; author: string; text: string; draftRevision: string; mediaRevision: string; createdAt: number }): QueueText;

  caption(): { text: string; revision: string };

  validateCaption(text: string): void;

  validateMessage(text: string): void;

  clearCaption(revision: string): void;

  onSent(conversationId: string): void;
  randomId(): string;
  now(): number;
}

export interface MediaSender {
  stage(files: File | readonly File[]): Promise<void>;
  remove(index: number): Promise<void>;
  send(): Promise<void>;
  saveNote(save: (urls: string[]) => Promise<void>): Promise<void>;

  cancelCompress(): void;

  holdSend(run: () => void): boolean;
}

export function createMediaSender(deps: MediaSenderDeps): MediaSender {

  let stageSeq = 0;

  let sendSeq = 0;

  let staging = 0;

  let compressing: AbortController | null = null;

  let heldSend: (() => void) | null = null;

  function holdSend(run: () => void): boolean {
    if (!staging && !deps.busy()) return false;
    heldSend = run;
    return true;
  }

  function releaseHeldSend(): void {
    if (staging || deps.busy() || !heldSend) return;
    const run = heldSend;
    heldSend = null;
    run();
  }

  async function stage(input: File | readonly File[]): Promise<void> {
    if (compressing) { deps.setError("Wait for the video to finish compressing, or cancel it."); return; }
    staging += 1;
    try { await stageFiles(Array.isArray(input) ? [...input] : [input as File]); }
    finally { staging -= 1; releaseHeldSend(); }
  }

  async function stageFiles(files: File[]): Promise<void> {
    deps.setError("");
    let refusal = "";
    const picked: { file: File; mime: string }[] = [];
    for (const file of files) {
      const check = pickAttachment(file, { compressible: Boolean(deps.compressVideo) });
      if (check.ok) picked.push({ file, mime: check.mime });
      else refusal ||= check.error;
    }
    if (!picked.length) { if (refusal) deps.setError(refusal); return; }

    const scopeKey = deps.scopeKey();
    const roomId = deps.roomId();
    const database = deps.database();
    const accountId = deps.accountId();
    if (!scopeKey || !roomId || !database || !accountId) { deps.setError("Open a conversation first."); return; }
    const seq = ++stageSeq;
    const read: Omit<StagedPhoto, "objectUrl">[] = [];
    try {
      for (const choice of picked) {
        let { file, mime } = choice;
        const video = isVideoMime(mime);
        if (video && deps.compressVideo) {
          const controller = new AbortController();
          compressing = controller;
          let smaller: File | null = null;
          try { smaller = await deps.compressVideo(file, controller.signal); } catch { smaller = null; }
          finally { compressing = null; }
          if (controller.signal.aborted) continue;
          if (smaller) { file = smaller; mime = smaller.type; }
        }
        const bytes = await deps.readBytes(file);
        if (bytes.byteLength > (video ? MAX_VIDEO_BYTES : MAX_IMAGE_BYTES)) { refusal ||= video ? "Videos must be under 30 MB." : "Photos must be under 12 MB."; continue; }
        const dims = video && deps.videoDims ? await deps.videoDims(file).catch(() => null) : null;
        read.push({ name: file.name || (video ? "video" : "photo"), mime, bytes, ...(dims ?? {}) });
      }
    } catch {
      deps.setError("Could not read that file.");
      return;
    }
    if (seq !== stageSeq) return;
    if (deps.scopeKey() !== scopeKey || deps.roomId() !== roomId || deps.database() !== database) {
      deps.setError("The room changed before the photo was ready. Try again.");
      return;
    }

    const previous = deps.busy() ? null : deps.media();
    const kept = previous?.photos ?? [];
    const room = MAX_PHOTOS - kept.length;
    if (read.length > room) refusal ||= `Up to ${MAX_PHOTOS} photos per message.`;
    const added = read.slice(0, Math.max(0, room)).map((photo) => ({ ...photo, objectUrl: URL.createObjectURL(new Blob([photo.bytes as Uint8Array<ArrayBuffer>], { type: photo.mime })) }));
    if (!added.length) { if (refusal) deps.setError(refusal); return; }
    const revokeAdded = () => { for (const photo of added) deps.revoke(photo.objectUrl); };
    const revision = deps.randomId();
    const photos = [...kept, ...added];

    try {
      await database.mediaDrafts.put({ conversationId: roomId, revision, photos: storedPhotos(photos), updatedAt: deps.now() });
    } catch {
      revokeAdded();
      deps.setError("Could not save the photo for this chat.");
      return;
    }
    if (seq !== stageSeq) { revokeAdded(); return; }

    if (deps.scopeKey() !== scopeKey || deps.accountId() !== accountId || deps.roomId() !== roomId || deps.database() !== database) {
      revokeAdded();
      deps.setError("The room changed before the photo was ready. Try again.");
      return;
    }
    const current = deps.media();
    if (current && current !== previous) for (const photo of current.photos) deps.revoke(photo.objectUrl);
    deps.setMedia({ revision, photos });
    if (refusal) deps.setError(refusal);
  }

  async function remove(index: number): Promise<void> {
    const current = deps.media();
    const photo = current?.photos[index];
    if (!current || !photo || deps.busy() || staging) return;
    deps.setError("");
    deps.revoke(photo.objectUrl);
    const photos = current.photos.filter((_, at) => at !== index);
    const next = photos.length ? { revision: deps.randomId(), photos } : null;
    deps.setMedia(next);
    const database = deps.database(), roomId = deps.roomId();
    if (!database || !roomId) return;
    try {
      await database.transaction("rw", database.mediaDrafts, async () => {
        const stored = await database.mediaDrafts.get(roomId);
        if (!stored || stored.revision !== current.revision) return;
        if (next) await database.mediaDrafts.put({ conversationId: roomId, revision: next.revision, photos: storedPhotos(photos), updatedAt: deps.now() });
        else await database.mediaDrafts.delete(roomId);
      });
    } catch { }
  }

  function stillValid(captured: { scopeKey: string; accountId: string; roomId: string; database: ClientDatabase }): boolean {
    return deps.scopeKey() === captured.scopeKey
      && deps.accountId() === captured.accountId
      && deps.database() === captured.database
      && deps.isAuthorized(captured.roomId);
  }

  async function uploadOnce(
    media: StagedMedia,
    index: number,
    channel: string,
    captured: { scopeKey: string; accountId: string; roomId: string; database: ClientDatabase },
  ): Promise<string> {
    const photo = media.photos[index]!;
    if (photo.uploadedUrl) return photo.uploadedUrl;
    const kind = isVideoMime(photo.mime) ? "video" : "image";
    const url = await deps.upload({ channel, kind, mime: photo.mime, data: deps.encode(photo.bytes), accountId: captured.accountId, ...(photo.width && photo.height ? { width: photo.width, height: photo.height } : {}) });
    if (!stillValid(captured)) throw new Error("Account changed. Reload before uploading a photo.");
    let absolute: URL;
    try { absolute = new URL(url, deps.origin()); } catch { throw new Error("Upload did not return a valid URL."); }
    if (absolute.origin !== new URL(deps.origin()).origin || !/^\/uploads\/[A-Za-z0-9_-]+$/.test(absolute.pathname)) {
      throw new Error("Upload did not return a valid URL.");
    }
    const withUrl = <T extends { uploadedUrl?: string }>(photos: T[]) => photos.map((item, at) => (at === index ? { ...item, uploadedUrl: absolute.href } : item));

    await captured.database.transaction("rw", captured.database.mediaDrafts, async () => {
      const current = await captured.database.mediaDrafts.get(captured.roomId);
      if (current && current.revision === media.revision) {
        await captured.database.mediaDrafts.put({ conversationId: current.conversationId, revision: current.revision, photos: withUrl(draftPhotos(current)), updatedAt: deps.now() });
      }
    });
    const staged = deps.media();
    if (staged?.revision === media.revision) deps.setMedia({ ...staged, photos: withUrl(staged.photos) });
    return absolute.href;
  }

  async function send(): Promise<void> {

    if (deps.busy() || staging) return;
    const media = deps.media();
    if (!media?.photos.length) return;
    const scopeKey = deps.scopeKey();
    const accountId = deps.accountId();
    const author = deps.authorAccount();
    const roomId = deps.roomId();
    const database = deps.database();
    const outbox = deps.outbox();
    if (!scopeKey || !accountId || !author || !roomId || !database || !outbox) return;
    const channel = deps.wireChannel(roomId);
    if (!channel) { deps.setError("This conversation is not ready for photos."); return; }

    const captured = { scopeKey, accountId, roomId, database };
    const seq = ++sendSeq;
    deps.setBusy(true);
    deps.setError("");
    try {
      const caption = deps.caption();

      if (caption.text) deps.validateCaption(caption.text);
      const urls: string[] = [];
      for (let index = 0; index < media.photos.length; index++) {
        urls.push(await uploadOnce(media, index, channel, captured));
        if (!stillValid(captured)) throw new Error("Conversation is no longer available.");
      }

      const texts = photoMessages(caption.text, urls, deps.validateMessage);
      const createdAt = deps.now();
      const queued = texts.map((text, index) => deps.buildQueueText({
        conversationId: roomId, author, text,

        draftRevision: caption.revision,
        mediaRevision: media.revision,
        createdAt: createdAt + index,
      }));

      await outbox.enqueueTexts(queued);
      if (!stillValid(captured)) return;

      deps.clearCaption(caption.revision);
      const staged = deps.media();
      if (staged?.revision === media.revision) {
        for (const photo of staged.photos) deps.revoke(photo.objectUrl);
        deps.setMedia(null);
      }
      deps.onSent(roomId);
    } catch (error) {

      if (seq === sendSeq) deps.setError(error instanceof Error ? error.message : "Could not send the photo. It is still here.");
    } finally {

      if (seq === sendSeq) deps.setBusy(false);
      releaseHeldSend();
    }
  }

  async function saveNote(save: (urls: string[]) => Promise<void>): Promise<void> {
    if (deps.busy() || staging) throw new Error("The photos are still getting ready. Try again.");
    const media = deps.media();
    if (!media?.photos.length) { await save([]); return; }
    const scopeKey = deps.scopeKey();
    const accountId = deps.accountId();
    const roomId = deps.roomId();
    const database = deps.database();
    if (!scopeKey || !accountId || !roomId || !database) throw new Error("Open Notes first.");
    const captured = { scopeKey, accountId, roomId, database };
    const seq = ++sendSeq;
    deps.setBusy(true);
    deps.setError("");
    try {
      const urls: string[] = [];
      for (let index = 0; index < media.photos.length; index++) urls.push(await uploadOnce(media, index, "notes", captured));
      await save(urls);
      await database.transaction("rw", database.mediaDrafts, async () => {
        const stored = await database.mediaDrafts.get(roomId);
        if (stored?.revision === media.revision) await database.mediaDrafts.delete(roomId);
      }).catch(() => { });
      const staged = deps.media();
      if (staged?.revision === media.revision) {
        for (const photo of staged.photos) deps.revoke(photo.objectUrl);
        deps.setMedia(null);
      }
    } finally {
      if (seq === sendSeq) deps.setBusy(false);
      releaseHeldSend();
    }
  }

  function cancelCompress(): void { compressing?.abort(); }

  return { stage, remove, send, saveNote, cancelCompress, holdSend };
}
