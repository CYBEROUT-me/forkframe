/** A ZIP writer that stores files without compression: images are already compressed. */

const crcTable = Array.from({ length: 256 }, (_, v) => {
  for (let i = 0; i < 8; i++) v = (v >>> 1) ^ (v & 1 ? 0xedb88320 : 0);
  return v;
});

export function crc32(data: Uint8Array) {
  let crc = -1;
  for (const x of data) crc = (crc >>> 8) ^ crcTable[(crc ^ x) & 255];
  return ~crc >>> 0;
}

/** Little-endian fields: pairs of (value, byte length). */
function bytes(...nums: number[]) {
  const out: number[] = [];
  for (let i = 0; i < nums.length; i += 2) {
    for (let j = 0; j < nums[i + 1]; j++) out.push((nums[i] >>> (8 * j)) & 255);
  }
  return Uint8Array.from(out);
}

export function zip(entries: [string, Uint8Array][]): Blob {
  const body: BlobPart[] = [];
  const directory: BlobPart[] = [];
  let offset = 0, size = 0;
  for (const [path, data] of entries) {
    const name = new TextEncoder().encode(path);
    // Flag 2048: names are UTF-8.
    const fields = bytes(20, 2, 2048, 2, 0, 2, 0, 2, 33, 2, crc32(data), 4, data.length, 4, data.length, 4, name.length, 2, 0, 2);
    body.push(bytes(0x04034b50, 4), fields, name, data as Uint8Array<ArrayBuffer>);
    directory.push(bytes(0x02014b50, 4, 20, 2), fields, bytes(0, 2, 0, 2, 0, 2, 0, 4, offset, 4), name);
    offset += 30 + name.length + data.length;
    size += 46 + name.length;
  }
  const end = bytes(0x06054b50, 4, 0, 4, entries.length, 2, entries.length, 2, size, 4, offset, 4, 0, 2);
  return new Blob([...body, ...directory, end], { type: 'application/zip' });
}
