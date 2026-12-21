import { inflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { readZipBlob, readZipDirectory } from '../start/zipread';
import { crc32 } from '../shared/zip';
import { clean, stemOf, suffix, unique } from './names';
import { encodePng } from './png';
import { orientation, orientationOnly, stripJpeg, stripPng, stripWebp } from './strip';
import { writeZip } from './zipwrite';

const bytes = (...parts: (string | number[] | Uint8Array)[]) => {
  const list = parts.map((p) => (typeof p === 'string' ? Uint8Array.from(p, (c) => c.charCodeAt(0)) : Uint8Array.from(p)));
  const out = new Uint8Array(list.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of list) { out.set(p, at); at += p.length; }
  return out;
};
const text = (b: Uint8Array) => String.fromCharCode(...b);

describe('names', () => {
  it('splits like PurePosixPath', () => {
    expect([suffix('a.jpg'), suffix('.profile'), suffix('a.'), suffix('a.tar.gz'), suffix('..a')]).toEqual(['.jpg', '', '', '.gz', '.a']);
    expect([stemOf('a.jpg'), stemOf('.profile'), stemOf('a.tar.gz')]).toEqual(['a', '.profile', 'a.tar']);
  });

  it('cleans like files.clean', () => {
    expect(clean('a/b:c?.jpg')).toBe('a_b_c_.jpg');
    expect(clean(' .hidden. ')).toBe('hidden');
    expect(clean('CON.txt')).toBe('_CON.txt');
    expect(clean('...')).toBe('file');
    expect(() => clean('x'.repeat(221))).toThrow('Shorten');
  });

  it('numbers repeats ignoring case', () => {
    expect(unique([['A.jpg', 1], ['a.jpg', 2], ['a.JPG', 3], ['b', 4]]).map(([n]) => n)).toEqual(['A.jpg', 'a (2).jpg', 'a (3).JPG', 'b']);
  });
});

describe('metadata', () => {
  const exif6 = bytes('Exif\0\0', [0x49, 0x49, 0x2a, 0, 8, 0, 0, 0, 2, 0, 0x0f, 1, 2, 0, 4, 0, 0, 0, 0x41, 0x42, 0x43, 0, 0x12, 1, 3, 0, 1, 0, 0, 0, 6, 0, 0, 0, 0, 0, 0, 0]);

  it('reads the orientation of either byte order', () => {
    expect(orientation(exif6.subarray(6))).toBe(6);
    expect(orientation(orientationOnly(8))).toBe(8);
    expect(orientation(bytes('junk'))).toBe(1);
  });

  it('keeps only the orientation of a JPEG', () => {
    const app0 = bytes([0xff, 0xe0, 0, 6], 'JFIF');
    const app1 = bytes([0xff, 0xe1, 0, exif6.length + 2], exif6);
    const com = bytes([0xff, 0xfe, 0, 7], 'hello');
    const scan = bytes([0xff, 0xda, 0, 2, 1, 2, 3, 0xff, 0xd9]);
    const out = stripJpeg(bytes([0xff, 0xd8], app0, app1, com, scan));
    const kept = bytes('Exif\0\0', orientationOnly(6));
    expect([...out]).toEqual([...bytes([0xff, 0xd8, 0xff, 0xe1, 0, kept.length + 2], kept, app0, scan)]);
  });

  it('drops PNG text and moves the orientation before the image data', () => {
    const chunk = (kind: string, body: Uint8Array) => {
      const b = bytes(kind, body);
      return bytes([0, 0, 0, body.length], b, [...new Uint8Array(new Uint32Array([crc32(b)]).buffer)].reverse());
    };
    const png = bytes('\x89PNG\r\n\x1a\n', chunk('IHDR', new Uint8Array(13)), chunk('tEXt', bytes('Author\0Me')), chunk('eXIf', exif6.subarray(6)), chunk('IDAT', bytes('x')), chunk('IEND', new Uint8Array()));
    const out = text(stripPng(png));
    expect(out).not.toContain('Author');
    expect(out.indexOf('eXIf')).toBeLessThan(out.indexOf('IDAT'));
    expect(stripPng(bytes(out))).toEqual(bytes(out));
  });

  it('drops WebP XMP and clears its flag', () => {
    const riff = (body: Uint8Array) => bytes('RIFF', [body.length & 255, body.length >> 8, 0, 0], body);
    const vp8x = bytes('VP8X', [10, 0, 0, 0], [0x0c, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    const xmp = bytes('XMP ', [3, 0, 0, 0], 'abc', [0]);
    const out = stripWebp(riff(bytes('WEBP', vp8x, xmp, bytes('VP8L', [1, 0, 0, 0], [7], [0]))));
    expect(text(out)).not.toContain('XMP');
    expect(out[20]).toBe(0);
  });
});

describe('PNG', () => {
  it('stores half-transparent pixels exactly', async () => {
    const w = 3, h = 2, px = Uint8Array.from({ length: w * h * 4 }, (_, i) => (i * 37 + 11) & 255);
    const png = new Uint8Array(await (await encodePng(px, w, h)).arrayBuffer());
    expect(text(png.subarray(12, 16))).toBe('IHDR');
    const size = new DataView(png.buffer).getUint32(33);
    const raw = inflateSync(png.subarray(41, 41 + size));
    // Undo the filters.
    const out = new Uint8Array(w * h * 4), stride = w * 4;
    for (let y = 0; y < h; y++) {
      const f = raw[y * (stride + 1)];
      for (let i = 0; i < stride; i++) {
        const x = raw[y * (stride + 1) + 1 + i];
        const a = i >= 4 ? out[y * stride + i - 4] : 0, b = y ? out[(y - 1) * stride + i] : 0, c = i >= 4 && y ? out[(y - 1) * stride + i - 4] : 0;
        const e = a + b - c, pa = Math.abs(e - a), pb = Math.abs(e - b), pc = Math.abs(e - c);
        const pred = [0, a, b, (a + b) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? b : c][f];
        out[y * stride + i] = (x + pred) & 255;
      }
    }
    expect([...out]).toEqual([...px]);
  });
});

describe('ZIP', () => {
  it('writes entries the reader and their CRCs agree on', async () => {
    const doc = new Blob(['a'.repeat(5000)]), pic = new Blob([new Uint8Array([1, 2, 3])]);
    const zip = await writeZip([{ name: 'notes.txt', data: doc, compress: true }, { name: '2/ünï.png', data: pic, compress: false }]);
    const entries = await readZipDirectory(zip);
    expect(entries.map((e) => [e.name, e.method, e.size])).toEqual([['notes.txt', 8, 5000], ['2/ünï.png', 0, 3]]);
    expect(entries[0].packed).toBeLessThan(100);
    expect(await (await readZipBlob(zip, entries[0]))!.text()).toBe('a'.repeat(5000));
    expect([...new Uint8Array(await (await readZipBlob(zip, entries[1]))!.arrayBuffer())]).toEqual([1, 2, 3]);
  });
});
