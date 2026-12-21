/**
 * A PNG encoder for RGBA pixels. Canvases store colors premultiplied by alpha and lose detail in
 * half-transparent pixels when they save a PNG; this writes the pixels exactly, as Pillow does.
 */
import { crc32 } from '../shared/zip';

function chunk(kind: string, body: Uint8Array) {
  const out = new Uint8Array(12 + body.length), v = new DataView(out.buffer);
  v.setUint32(0, body.length);
  for (let i = 0; i < 4; i++) out[4 + i] = kind.charCodeAt(i);
  out.set(body, 8);
  v.setUint32(8 + body.length, crc32(out.subarray(4, 8 + body.length)));
  return out;
}

/** Each row with the filter that makes it smallest (sum of absolute values), like libpng. */
export function filterRows(data: Uint8Array | Uint8ClampedArray, width: number, height: number) {
  const stride = width * 4, out = new Uint8Array(height * (stride + 1));
  const trial = [0, 1, 2, 3, 4].map(() => new Uint8Array(stride));
  const zero = new Uint8Array(stride);
  for (let y = 0; y < height; y++) {
    const row = data.subarray(y * stride, (y + 1) * stride);
    const up = y ? data.subarray((y - 1) * stride, y * stride) : zero;
    let best = 0, bestSum = Infinity;
    for (let f = 0; f < 5; f++) {
      const t = trial[f];
      let sum = 0;
      for (let i = 0; i < stride; i++) {
        const a = i >= 4 ? row[i - 4] : 0, b = up[i], c = i >= 4 ? up[i - 4] : 0, x = row[i];
        let p: number;
        if (f === 0) p = x;
        else if (f === 1) p = x - a;
        else if (f === 2) p = x - b;
        else if (f === 3) p = x - ((a + b) >> 1);
        else {
          const e = a + b - c, pa = Math.abs(e - a), pb = Math.abs(e - b), pc = Math.abs(e - c);
          p = x - (pa <= pb && pa <= pc ? a : pb <= pc ? b : c);
        }
        p &= 255;
        t[i] = p;
        sum += p < 128 ? p : 256 - p;
        if (sum >= bestSum) break;
      }
      if (sum < bestSum) { bestSum = sum; best = f; }
    }
    // The early exit above leaves partial rows: compute the winner again in full.
    const at = y * (stride + 1);
    out[at] = best;
    const t = trial[best];
    for (let i = 0; i < stride; i++) {
      const a = i >= 4 ? row[i - 4] : 0, b = up[i], c = i >= 4 ? up[i - 4] : 0, x = row[i];
      let p: number;
      if (best === 0) p = x;
      else if (best === 1) p = x - a;
      else if (best === 2) p = x - b;
      else if (best === 3) p = x - ((a + b) >> 1);
      else {
        const e = a + b - c, pa = Math.abs(e - a), pb = Math.abs(e - b), pc = Math.abs(e - c);
        p = x - (pa <= pb && pa <= pc ? a : pb <= pc ? b : c);
      }
      t[i] = p & 255;
    }
    out.set(t, at + 1);
  }
  return out;
}

export async function encodePng(data: Uint8Array | Uint8ClampedArray, width: number, height: number): Promise<Blob> {
  const head = new Uint8Array(13), v = new DataView(head.buffer);
  v.setUint32(0, width);
  v.setUint32(4, height);
  head.set([8, 6, 0, 0, 0], 8); // 8 bits, RGBA, deflate, adaptive filters, no interlace
  const raw = filterRows(data, width, height);
  const packed = new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer());
  const signature = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return new Blob([signature, chunk('IHDR', head), chunk('IDAT', packed), chunk('IEND', new Uint8Array())], { type: 'image/png' });
}
