/**
 * Remove metadata from JPEG, PNG and WebP without touching the pixels, as forkframe/ops/docs.py does:
 * camera, GPS, author and editing details go; the EXIF orientation stays so photos stay upright.
 */
import { crc32 } from '../shared/zip';

export class StripError extends Error {}

/** EXIF orientation (1-8) from raw TIFF data; 1 when absent or damaged. */
export function orientation(tiff: Uint8Array): number {
  try {
    const v = new DataView(tiff.buffer, tiff.byteOffset, tiff.byteLength);
    const little = v.getUint16(0) === 0x4949;
    if (!little && v.getUint16(0) !== 0x4d4d) return 1;
    const ifd = v.getUint32(4, little), count = v.getUint16(ifd, little);
    for (let i = 0; i < count; i++) {
      const at = ifd + 2 + i * 12;
      if (v.getUint16(at, little) !== 0x0112) continue;
      const type = v.getUint16(at + 2, little);
      const value = type === 3 ? v.getUint16(at + 8, little) : type === 4 ? v.getUint32(at + 8, little) : 1;
      return value >= 1 && value <= 8 ? value : 1;
    }
  } catch {
    // Damaged EXIF is dropped like any other metadata.
  }
  return 1;
}

/** Minimal TIFF data with only the orientation, byte for byte what the server writes. */
export function orientationOnly(value: number) {
  return Uint8Array.from([0x4d, 0x4d, 0, 0x2a, 0, 0, 0, 8, 0, 1, 1, 0x12, 0, 3, 0, 0, 0, 1, 0, value, 0, 0, 0, 0, 0, 0]);
}

const ascii = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0));
const same = (a: Uint8Array, at: number, s: string) => s.split('').every((c, i) => a[at + i] === c.charCodeAt(0));

function join(parts: Uint8Array[]) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

const be16 = (n: number) => Uint8Array.from([n >> 8, n & 255]);
const be32 = (n: number) => Uint8Array.from([n >>> 24, (n >> 16) & 255, (n >> 8) & 255, n & 255]);
const le32 = (n: number) => Uint8Array.from([n & 255, (n >> 8) & 255, (n >> 16) & 255, n >>> 24]);

/** Drop APP1 (EXIF, XMP), APP12, APP13 (IPTC) and comments. */
export function stripJpeg(data: Uint8Array) {
  if (data[0] !== 0xff || data[1] !== 0xd8) throw new StripError('Damaged JPEG.');
  const out = [data.subarray(0, 2)];
  let i = 2, turn = 1;
  while (i + 4 <= data.length) {
    if (data[i] !== 0xff) throw new StripError('Damaged JPEG.');
    const marker = data[i + 1];
    if (marker === 0xda) break;
    const size = (data[i + 2] << 8) | data[i + 3];
    const segment = data.subarray(i, i + 2 + size);
    if (marker === 0xe1 && same(segment, 4, 'Exif\0\0')) turn = orientation(segment.subarray(10));
    else if (![0xe1, 0xec, 0xed, 0xfe].includes(marker)) out.push(segment);
    i += 2 + size;
  }
  if (turn !== 1) {
    const payload = join([ascii('Exif\0\0'), orientationOnly(turn)]);
    out.splice(1, 0, join([Uint8Array.from([0xff, 0xe1]), be16(payload.length + 2), payload]));
  }
  out.push(data.subarray(i));
  return join(out);
}

/** Drop text, time and EXIF chunks; keep pixels, color profile and transparency. */
export function stripPng(data: Uint8Array) {
  if (!same(data, 0, '\x89PNG\r\n\x1a\n')) throw new StripError('Damaged PNG.');
  const v = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const out = [data.subarray(0, 8)];
  let i = 8, turn = 1;
  while (i + 8 <= data.length) {
    const size = v.getUint32(i), kind = String.fromCharCode(...data.subarray(i + 4, i + 8));
    const chunk = data.subarray(i, i + 12 + size);
    if (kind === 'eXIf') turn = orientation(chunk.subarray(8, 8 + size));
    else if (kind === 'IDAT' && turn !== 1) {
      // Keep only the orientation, before the image data as the format asks.
      const body = join([ascii('eXIf'), orientationOnly(turn)]);
      out.push(join([be32(body.length - 4), body, be32(crc32(body))]));
      turn = 1;
    }
    if (!['tEXt', 'zTXt', 'iTXt', 'tIME', 'eXIf'].includes(kind)) out.push(chunk);
    i += 12 + size;
  }
  return join(out);
}

/** Drop XMP and EXIF chunks (EXIF keeps only the orientation) and fix their flags. */
export function stripWebp(data: Uint8Array) {
  if (!same(data, 0, 'RIFF') || !same(data, 8, 'WEBP')) throw new StripError('Damaged WebP.');
  const v = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const chunks: Uint8Array[] = [];
  let i = 12, kept = false;
  while (i + 8 <= data.length) {
    const kind = String.fromCharCode(...data.subarray(i, i + 4)), size = v.getUint32(i + 4, true);
    const chunk = data.subarray(i, i + 8 + size + (size & 1));
    if (kind === 'EXIF') {
      const raw = chunk.subarray(8, 8 + size);
      const turn = orientation(same(raw, 0, 'Exif\0\0') ? raw.subarray(6) : raw);
      if (turn !== 1) {
        const tiff = orientationOnly(turn);
        chunks.push(join([ascii('EXIF'), le32(tiff.length), tiff, new Uint8Array(tiff.length & 1)]));
        kept = true;
      }
    } else if (kind !== 'XMP ') chunks.push(chunk);
    i += 8 + size + (size & 1);
  }
  for (const [k, chunk] of chunks.entries()) {
    if (!same(chunk, 0, 'VP8X')) continue;
    const copy = chunk.slice();
    copy[8] = (chunk[8] & ~0x0c) | (kept ? 0x08 : 0);
    chunks[k] = copy;
  }
  const body = join([ascii('WEBP'), ...chunks]);
  return join([ascii('RIFF'), le32(body.length), body]);
}

/** The stripper for a file extension, or null where the browser cannot do it without the server. */
export function stripperFor(ext: string) {
  return ext === 'jpg' || ext === 'jpeg' ? stripJpeg : ext === 'png' ? stripPng : ext === 'webp' ? stripWebp : null;
}
