// Reads a ZIP from disk for imports, treating it as untrusted. The central directory is read
// first; an entry is then read on demand, inflated as a stream and counted, so a file that
// unpacks to more than it declared (or more than the caller allows) stops the read. Only what the
// export writer makes is accepted: stored or deflated entries, no encryption, no ZIP64.

import { open, type FileHandle } from "node:fs/promises";
import { createInflateRaw } from "node:zlib";

export type ZipEntry = { name: string; method: number; crc: number; packed: number; size: number; offset: number };

const MAX_ENTRIES = 20_000;
const MAX_DIRECTORY_BYTES = 8 * 1024 * 1024;

export class ZipReader {
  private constructor(private readonly handle: FileHandle, readonly entries: ZipEntry[]) {}

  static async open(path: string): Promise<ZipReader> {
    const handle = await open(path, "r");
    try {
      const { size } = await handle.stat();
      const tail = Buffer.alloc(Math.min(size, 22 + 0xffff));
      await handle.read(tail, 0, tail.length, size - tail.length);
      let end = -1;
      for (let at = tail.length - 22; at >= 0; at--) if (tail.readUInt32LE(at) === 0x06054b50) { end = at; break; }
      if (end < 0) throw new Error("This is not a zip file.");
      const count = tail.readUInt16LE(end + 10), directorySize = tail.readUInt32LE(end + 12), directoryAt = tail.readUInt32LE(end + 16);
      if (count === 0xffff || directoryAt === 0xffffffff) throw new Error("ZIP64 archives are not supported.");
      if (count > MAX_ENTRIES || directorySize > MAX_DIRECTORY_BYTES || directoryAt + directorySize > size) throw new Error("The zip's file list is not valid.");
      const directory = Buffer.alloc(directorySize);
      await handle.read(directory, 0, directorySize, directoryAt);
      const entries: ZipEntry[] = [];
      const seen = new Set<string>();
      let at = 0;
      for (let index = 0; index < count; index++) {
        if (at + 46 > directory.length || directory.readUInt32LE(at) !== 0x02014b50) throw new Error("The zip's file list is not valid.");
        const flags = directory.readUInt16LE(at + 8), method = directory.readUInt16LE(at + 10);
        const nameLength = directory.readUInt16LE(at + 28), extra = directory.readUInt16LE(at + 30), comment = directory.readUInt16LE(at + 32);
        const name = directory.subarray(at + 46, at + 46 + nameLength).toString("utf8");
        if (flags & 1) throw new Error("Encrypted zips are not supported.");
        if (method !== 0 && method !== 8) throw new Error(`${name}: unsupported compression.`);
        if (seen.has(name)) throw new Error(`${name}: listed twice in the zip.`);
        seen.add(name);
        const entry = { name, method, crc: directory.readUInt32LE(at + 16), packed: directory.readUInt32LE(at + 20), size: directory.readUInt32LE(at + 24), offset: directory.readUInt32LE(at + 42) };
        if (entry.packed === 0xffffffff || entry.size === 0xffffffff || entry.offset + 30 + entry.packed > size) throw new Error(`${name}: not valid in this zip.`);
        entries.push(entry);
        at += 46 + nameLength + extra + comment;
      }
      return new ZipReader(handle, entries);
    } catch (error) {
      await handle.close();
      throw error;
    }
  }

  entry(name: string): ZipEntry | undefined {
    return this.entries.find((item) => item.name === name);
  }

  // The entry's bytes in chunks. Stops with an error when it unpacks past `limit` or past the
  // size the zip declared, and when the finished data does not match its checksum.
  async *chunks(entry: ZipEntry, limit: number): AsyncGenerator<Uint8Array> {
    if (entry.size > limit) throw new Error(`${entry.name} is larger than the import allows.`);
    const header = Buffer.alloc(30);
    await this.handle.read(header, 0, 30, entry.offset);
    if (header.readUInt32LE(0) !== 0x04034b50) throw new Error(`${entry.name}: not valid in this zip.`);
    const start = entry.offset + 30 + header.readUInt16LE(26) + header.readUInt16LE(28);
    const raw = this.handle.createReadStream({ start, end: start + entry.packed - 1, autoClose: false });
    const source: AsyncIterable<Buffer> = entry.packed === 0 ? (async function* () {})() : entry.method === 8 ? raw.pipe(createInflateRaw()) : raw;
    let total = 0, crc = 0;
    for await (const chunk of source) {
      total += chunk.length;
      if (total > entry.size) throw new Error(`${entry.name} unpacks to more than the zip says.`);
      crc = Bun.hash.crc32(chunk, crc);
      yield chunk;
    }
    if (total !== entry.size || crc !== entry.crc) throw new Error(`${entry.name} is damaged.`);
  }

  async bytes(entry: ZipEntry, limit: number): Promise<Uint8Array> {
    const parts: Uint8Array[] = [];
    for await (const chunk of this.chunks(entry, limit)) parts.push(chunk);
    return Buffer.concat(parts);
  }

  // A JSONL entry one line at a time, without holding the file.
  async *lines(entry: ZipEntry, limit: number, maxLine = 256 * 1024): AsyncGenerator<string> {
    const decoder = new TextDecoder("utf-8", { fatal: true });
    let rest = "";
    for await (const chunk of this.chunks(entry, limit)) {
      rest += decoder.decode(chunk, { stream: true });
      let cut: number;
      while ((cut = rest.indexOf("\n")) >= 0) {
        const line = rest.slice(0, cut);
        rest = rest.slice(cut + 1);
        if (line) yield line;
      }
      if (rest.length > maxLine) throw new Error(`${entry.name} has a line longer than the import allows.`);
    }
    rest += decoder.decode();
    if (rest) yield rest;
  }

  close(): Promise<void> {
    return this.handle.close();
  }
}
