/** A ZIP writer for results made in the browser: media stored as they are, documents and tables compressed. */

const table = Array.from({ length: 256 }, (_, v) => {
  for (let i = 0; i < 8; i++) v = (v >>> 1) ^ (v & 1 ? 0xedb88320 : 0);
  return v >>> 0;
});
const crcTable = Uint32Array.from(table);

/** CRC-32 of a file, read in parts. */
export async function crcOf(blob: Blob) {
  let crc = 0xffffffff;
  const reader = blob.stream().getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    for (let i = 0; i < value.length; i++) crc = (crc >>> 8) ^ crcTable[(crc ^ value[i]) & 255];
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export interface ZipFile { name: string; data: Blob; compress: boolean }

function dosTime(d: Date) {
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1),
    date: ((Math.max(1980, d.getFullYear()) - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  };
}

function header(size: number) {
  const b = new Uint8Array(size);
  return { b, v: new DataView(b.buffer) };
}

export async function writeZip(files: ZipFile[], now = new Date()): Promise<Blob> {
  const { time, date } = dosTime(now);
  const parts: BlobPart[] = [], directory: BlobPart[] = [];
  let offset = 0, dirSize = 0;
  for (const f of files) {
    const name = new TextEncoder().encode(f.name);
    const crc = await crcOf(f.data);
    const body = f.compress ? await new Response(f.data.stream().pipeThrough(new CompressionStream('deflate-raw'))).blob() : f.data;
    const method = f.compress ? 8 : 0;
    const local = header(30);
    local.v.setUint32(0, 0x04034b50, true);
    local.v.setUint16(4, 20, true);
    local.v.setUint16(6, 0x0800, true); // UTF-8 names
    local.v.setUint16(8, method, true);
    local.v.setUint16(10, time, true);
    local.v.setUint16(12, date, true);
    local.v.setUint32(14, crc, true);
    local.v.setUint32(18, body.size, true);
    local.v.setUint32(22, f.data.size, true);
    local.v.setUint16(26, name.length, true);
    parts.push(local.b, name, body);
    const central = header(46);
    central.v.setUint32(0, 0x02014b50, true);
    central.v.setUint16(4, 20, true);
    central.v.setUint16(6, 20, true);
    central.b.set(local.b.subarray(6, 28), 8);
    central.v.setUint16(28, name.length, true);
    central.v.setUint32(42, offset, true);
    directory.push(central.b, name);
    offset += 30 + name.length + body.size;
    dirSize += 46 + name.length;
  }
  const end = header(22);
  end.v.setUint32(0, 0x06054b50, true);
  end.v.setUint16(8, files.length, true);
  end.v.setUint16(10, files.length, true);
  end.v.setUint32(12, dirSize, true);
  end.v.setUint32(16, offset, true);
  return new Blob([...parts, ...directory, end.b], { type: 'application/zip' });
}
