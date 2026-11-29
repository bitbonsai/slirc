// A small streaming ZIP writer for exports. Entries are written one at a time, each in chunks, so
// nothing larger than one chunk is held in memory. Text entries are deflated chunk by chunk (each
// chunk ends on a sync flush, and an empty final block closes the stream); files that are already
// compressed are stored as they are. Sizes and CRC follow each entry in a data descriptor and are
// repeated in the central directory, which is what unzip, Archive Utility and zip libraries read.
// No ZIP64: an entry or an archive of 4 GB or more is refused instead of written wrong.

import { constants, deflateRawSync } from "node:zlib";

type Sink = { write(chunk: Uint8Array): unknown; flush(): unknown; end(): unknown };
type Entry = { name: Uint8Array; method: number; crc: number; packed: number; size: number; offset: number };

const LIMIT = 0xffff_ffff;
const FLAGS = 0x0808; // sizes follow the data; names are UTF-8
const DOS_TIME = 0;
const DOS_DATE = 0x21; // 1 January 1980: entries carry no clock of their own
const DEFLATE_END = new Uint8Array([0x03, 0x00]);

function bytes(length: number, fill: (view: DataView) => void): Uint8Array {
  const buffer = new Uint8Array(length);
  fill(new DataView(buffer.buffer));
  return buffer;
}

export class ZipWriter {
  private readonly entries: Entry[] = [];
  private offset = 0;
  private open: Entry | null = null;

  constructor(private readonly sink: Sink) {}

  private put(chunk: Uint8Array): void {
    this.offset += chunk.length;
    if (this.offset >= LIMIT) throw new Error("The export is too large for one zip file.");
    this.sink.write(chunk);
  }

  // Start an entry. `compress` deflates it; pass false for images and video.
  begin(path: string, compress: boolean): void {
    if (this.open) throw new Error("zip entry still open");
    const name = new TextEncoder().encode(path);
    const entry: Entry = { name, method: compress ? 8 : 0, crc: 0, packed: 0, size: 0, offset: this.offset };
    this.put(bytes(30, (view) => {
      view.setUint32(0, 0x04034b50, true); view.setUint16(4, 20, true); view.setUint16(6, FLAGS, true); view.setUint16(8, entry.method, true);
      view.setUint16(10, DOS_TIME, true); view.setUint16(12, DOS_DATE, true); view.setUint16(26, name.length, true);
    }));
    this.put(name);
    this.open = entry;
  }

  async write(chunk: Uint8Array | string): Promise<void> {
    const entry = this.open;
    if (!entry) throw new Error("no zip entry open");
    const data = typeof chunk === "string" ? new TextEncoder().encode(chunk) : chunk;
    if (!data.length) return;
    entry.crc = Bun.hash.crc32(data, entry.crc);
    entry.size += data.length;
    const packed = entry.method === 8 ? deflateRawSync(data, { finishFlush: constants.Z_SYNC_FLUSH }) : data;
    entry.packed += packed.length;
    if (entry.size >= LIMIT) throw new Error("The export is too large for one zip file.");
    this.put(packed);
    await this.sink.flush();
  }

  end(): void {
    const entry = this.open;
    if (!entry) throw new Error("no zip entry open");
    if (entry.method === 8) { this.put(DEFLATE_END); entry.packed += DEFLATE_END.length; }
    this.put(bytes(16, (view) => {
      view.setUint32(0, 0x08074b50, true); view.setUint32(4, entry.crc, true); view.setUint32(8, entry.packed, true); view.setUint32(12, entry.size, true);
    }));
    this.entries.push(entry);
    this.open = null;
  }

  async file(path: string, content: Uint8Array | string, compress = true): Promise<void> {
    this.begin(path, compress);
    await this.write(content);
    this.end();
  }

  async finish(): Promise<void> {
    if (this.open) throw new Error("zip entry still open");
    if (this.entries.length > 0xffff) throw new Error("The export has too many files for one zip file.");
    const start = this.offset;
    for (const entry of this.entries) {
      this.put(bytes(46, (view) => {
        view.setUint32(0, 0x02014b50, true); view.setUint16(4, 20, true); view.setUint16(6, 20, true); view.setUint16(8, FLAGS, true); view.setUint16(10, entry.method, true);
        view.setUint16(12, DOS_TIME, true); view.setUint16(14, DOS_DATE, true); view.setUint32(16, entry.crc, true); view.setUint32(20, entry.packed, true);
        view.setUint32(24, entry.size, true); view.setUint16(28, entry.name.length, true); view.setUint32(42, entry.offset, true);
      }));
      this.put(entry.name);
    }
    const size = this.offset - start;
    this.put(bytes(22, (view) => {
      view.setUint32(0, 0x06054b50, true); view.setUint16(8, this.entries.length, true); view.setUint16(10, this.entries.length, true);
      view.setUint32(12, size, true); view.setUint32(16, start, true);
    }));
    await this.sink.flush();
    await this.sink.end();
  }
}
