/** Reads a ZIP in the browser: the central directory for the list, and single entries on demand. Nothing is unpacked on a server. */

export interface ZipEntry {
  name: string;
  size: number;
  packed: number;
  directory: boolean;
  encrypted: boolean;
  method: number;
  /** Where the local header starts. */
  offset: number;
}

const u16 = (v: DataView, o: number) => v.getUint16(o, true);
const u32 = (v: DataView, o: number) => v.getUint32(o, true);
const u64 = (v: DataView, o: number) => Number(v.getBigUint64(o, true));

const view = (b: ArrayBuffer) => new DataView(b);

/** The entries of a ZIP file. Throws when the file is not a ZIP. */
export async function readZipDirectory(file: Blob): Promise<ZipEntry[]> {
  const tailSize = Math.min(file.size, 65535 + 22 + 20);
  const tailStart = file.size - tailSize;
  const tail = view(await file.slice(tailStart).arrayBuffer());
  let end = -1;
  for (let i = tail.byteLength - 22; i >= 0; i--) {
    if (u32(tail, i) === 0x06054b50) { end = i; break; }
  }
  if (end < 0) throw Error('Not a ZIP file');
  let count = u16(tail, end + 10), size = u32(tail, end + 12), offset = u32(tail, end + 16);
  // ZIP64: the real numbers are in a record in front of the end record.
  if ((count === 0xffff || size === 0xffffffff || offset === 0xffffffff) && end >= 20 && u32(tail, end - 20) === 0x07064b50) {
    const at = u64(tail, end - 20 + 8);
    const rec = view(await file.slice(at, at + 56).arrayBuffer());
    if (u32(rec, 0) === 0x06064b50) { count = u64(rec, 32); size = u64(rec, 40); offset = u64(rec, 48); }
  }
  if (offset + size > file.size) throw Error('Damaged ZIP file');
  const dir = view(await file.slice(offset, offset + size).arrayBuffer());
  const bytes = new Uint8Array(dir.buffer);
  const entries: ZipEntry[] = [];
  let p = 0;
  while (p + 46 <= dir.byteLength && u32(dir, p) === 0x02014b50 && entries.length < count) {
    const flags = u16(dir, p + 8), method = u16(dir, p + 10);
    let packed = u32(dir, p + 20), full = u32(dir, p + 24), at = u32(dir, p + 42);
    const n = u16(dir, p + 28), m = u16(dir, p + 30), k = u16(dir, p + 32);
    const raw = bytes.subarray(p + 46, p + 46 + n);
    const name = new TextDecoder(flags & 2048 ? 'utf-8' : 'windows-1252').decode(raw);
    // ZIP64 extra field: only the values that were 0xFFFFFFFF are present, in this order.
    for (let x = p + 46 + n, stop = x + m; x + 4 <= stop;) {
      const id = u16(dir, x), len = u16(dir, x + 2);
      if (id === 1) {
        let y = x + 4;
        if (full === 0xffffffff) { full = u64(dir, y); y += 8; }
        if (packed === 0xffffffff) { packed = u64(dir, y); y += 8; }
        if (at === 0xffffffff) at = u64(dir, y);
      }
      x += 4 + len;
    }
    entries.push({ name, size: full, packed, directory: name.endsWith('/'), encrypted: !!(flags & 1), method, offset: at });
    p += 46 + n + m + k;
  }
  return entries;
}

/** The text of one entry, or null when it is missing, encrypted or too large. */
export async function readZipText(file: Blob, entries: ZipEntry[], name: string, limit = 64 * 1024 ** 2): Promise<string | null> {
  const e = entries.find((x) => x.name === name);
  if (!e || e.encrypted || e.size > limit) return null;
  const head = view(await file.slice(e.offset, e.offset + 30).arrayBuffer());
  if (u32(head, 0) !== 0x04034b50) return null;
  const start = e.offset + 30 + u16(head, 26) + u16(head, 28);
  const data = file.slice(start, start + e.packed);
  if (e.method === 0) return data.text();
  if (e.method !== 8) return null;
  return new Response(data.stream().pipeThrough(new DecompressionStream('deflate-raw'))).text();
}

/** The bytes of one entry, or null when it is encrypted, too large or packed in a way browsers cannot read. */
export async function readZipBlob(file: Blob, e: ZipEntry, limit = 512 * 1024 ** 2): Promise<Blob | null> {
  if (e.directory || e.encrypted || e.size > limit) return null;
  const head = view(await file.slice(e.offset, e.offset + 30).arrayBuffer());
  if (u32(head, 0) !== 0x04034b50) return null;
  const start = e.offset + 30 + u16(head, 26) + u16(head, 28);
  const data = file.slice(start, start + e.packed);
  if (e.method === 0) return data;
  if (e.method !== 8) return null;
  return new Response(data.stream().pipeThrough(new DecompressionStream('deflate-raw'))).blob();
}
