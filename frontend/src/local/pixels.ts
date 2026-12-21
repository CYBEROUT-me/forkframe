/**
 * The image steps of forkframe.ops.images (apply, and the JPEG flattening in encode)
 * on raw RGBA buffers, ported from Pillow's C code so the browser produces the server's
 * exact pixels. No DOM: runs in workers and in Node. Checked byte for byte against
 * Pillow by pixels.test.ts (fixtures from scripts/pixel_fixtures.py).
 *
 * Pillow details that matter for exactness:
 * - RGBA is premultiplied ('RGBa') around resampling and blurring: MULDIV255 rounding going
 *   in, truncating integer division coming back (lossy, so an unchanged resize is a copy).
 * - Resize boxes and filter radii are C floats: Math.fround wherever Pillow holds a float.
 * - Lanczos weights are quantised to 22-bit integers; each axis is one integer pass.
 * - The Gaussian blur is three extended box blurs per axis in 8.24 fixed point.
 * - Python's round() in the levels table rounds halves to even.
 */
import type { ImageJobStep } from '../graph/types';

/** RGBA, straight (non-premultiplied) alpha, row-major, like a Pillow 'RGBA' image. */
export interface Pixels { width: number; height: number; data: Uint8ClampedArray }
/** Draws a watermark; supplied by the caller (needs a canvas). */
export type Marker = (img: Pixels, step: Extract<ImageJobStep, { type: 'watermark' }>) => Pixels;

const f32 = Math.fround;

function blank(width: number, height: number): Pixels {
  return { width, height, data: new Uint8ClampedArray(width * height * 4) };
}

function copy(img: Pixels): Pixels {
  return { width: img.width, height: img.height, data: new Uint8ClampedArray(img.data) };
}

/** A plain byte view of the pixel data (faster stores than the clamped array). */
function bytes(img: Pixels) {
  return new Uint8Array(img.data.buffer, img.data.byteOffset, img.data.byteLength);
}

/* ---------- premultiplied alpha (Convert.c) ---------- */

/** RGBA -> RGBa: c * a / 255 with MULDIV255 rounding. */
export function premultiply(img: Pixels): Pixels {
  const out = blank(img.width, img.height), s = bytes(img), d = bytes(out);
  for (let i = 0; i < s.length; i += 4) {
    const a = s[i + 3];
    let t = s[i] * a + 128; d[i] = ((t >> 8) + t) >> 8;
    t = s[i + 1] * a + 128; d[i + 1] = ((t >> 8) + t) >> 8;
    t = s[i + 2] * a + 128; d[i + 2] = ((t >> 8) + t) >> 8;
    d[i + 3] = a;
  }
  return out;
}

/** RGBa -> RGBA: alpha 0 and 255 copy, else min(255, floor(255 * c / a)). */
export function unpremultiply(img: Pixels): Pixels {
  const out = blank(img.width, img.height), s = bytes(img), d = bytes(out);
  for (let i = 0; i < s.length; i += 4) {
    const a = s[i + 3];
    if (a === 0 || a === 255) {
      d[i] = s[i]; d[i + 1] = s[i + 1]; d[i + 2] = s[i + 2];
    } else {
      let v = (255 * s[i] / a) | 0; d[i] = v > 255 ? 255 : v;
      v = (255 * s[i + 1] / a) | 0; d[i + 1] = v > 255 ? 255 : v;
      v = (255 * s[i + 2] / a) | 0; d[i + 2] = v > 255 ? 255 : v;
    }
    d[i + 3] = a;
  }
  return out;
}

/* ---------- Lanczos resampling (Resample.c) ---------- */

const PRECISION_BITS = 22;

function sinc(x: number) {
  if (x === 0) return 1;
  x *= Math.PI;
  return Math.sin(x) / x;
}

function lanczos(x: number) {
  return -3 <= x && x < 3 ? sinc(x) * sinc(x / 3) : 0;
}

interface Coeffs { ksize: number; bounds: Int32Array; k: Int32Array }

/** precompute_coeffs + normalize_coeffs_8bpc for one axis. in0/in1 are C floats. */
function coeffs(inSize: number, in0: number, in1: number, outSize: number): Coeffs {
  const scale = f32(in1 - in0) / outSize;
  const filterscale = scale < 1 ? 1 : scale;
  const support = 3 * filterscale;
  const ksize = Math.ceil(support) * 2 + 1;
  const bounds = new Int32Array(outSize * 2), k = new Int32Array(outSize * ksize);
  const w = new Float64Array(ksize), ss = 1 / filterscale;
  for (let xx = 0; xx < outSize; xx++) {
    const center = in0 + (xx + 0.5) * scale;
    let xmin = Math.trunc(center - support + 0.5);
    if (xmin < 0) xmin = 0;
    let xmax = Math.trunc(center + support + 0.5);
    if (xmax > inSize) xmax = inSize;
    xmax -= xmin;
    let total = 0;
    for (let x = 0; x < xmax; x++) {
      const v = lanczos((x + xmin - center + 0.5) * ss);
      w[x] = v;
      total += v;
    }
    const base = xx * ksize;
    for (let x = 0; x < xmax; x++) {
      const v = (total !== 0 ? w[x] / total : w[x]) * (1 << PRECISION_BITS);
      k[base + x] = v < 0 ? Math.trunc(-0.5 + v) : Math.trunc(0.5 + v);
    }
    bounds[xx * 2] = xmin;
    bounds[xx * 2 + 1] = xmax;
  }
  return { ksize, bounds, k };
}

const clip8 = (ss: number) => {
  const v = ss >> PRECISION_BITS;
  return v < 0 ? 0 : v > 255 ? 255 : v;
};

/**
 * ImagingResampleHorizontal_8bpc: source rows rowFirst .. rowFirst + outH; coefficient
 * bounds are shifted left by colShift (the first source column kept in src).
 */
function horizontal(src: Uint8Array, srcW: number, rowFirst: number, outW: number, outH: number, c: Coeffs, colShift: number) {
  const out = new Uint8Array(outW * outH * 4), { ksize, bounds, k } = c, half = 1 << (PRECISION_BITS - 1);
  for (let yy = 0; yy < outH; yy++) {
    const row = (yy + rowFirst) * srcW * 4;
    let o = yy * outW * 4;
    for (let xx = 0; xx < outW; xx++) {
      const xmax = bounds[xx * 2 + 1], kb = xx * ksize;
      let p = row + (bounds[xx * 2] - colShift) * 4;
      let s0 = half, s1 = half, s2 = half, s3 = half;
      for (let x = 0; x < xmax; x++, p += 4) {
        const w = k[kb + x];
        s0 += src[p] * w; s1 += src[p + 1] * w; s2 += src[p + 2] * w; s3 += src[p + 3] * w;
      }
      out[o++] = clip8(s0); out[o++] = clip8(s1); out[o++] = clip8(s2); out[o++] = clip8(s3);
    }
  }
  return out;
}

/**
 * ImagingResampleVertical_8bpc on source columns colFirst .. colFirst + outW; coefficient
 * bounds are shifted up by rowShift (the first source row kept in src).
 */
function vertical(src: Uint8Array, srcW: number, colFirst: number, outW: number, outH: number, c: Coeffs, rowShift: number) {
  const n = outW * 4, stride = srcW * 4, out = new Uint8Array(n * outH), acc = new Int32Array(n), { ksize, bounds, k } = c;
  const half = 1 << (PRECISION_BITS - 1);
  for (let yy = 0; yy < outH; yy++) {
    acc.fill(half);
    const ymin = bounds[yy * 2] - rowShift, ymax = bounds[yy * 2 + 1], kb = yy * ksize;
    for (let y = 0; y < ymax; y++) {
      const wt = k[kb + y], row = (ymin + y) * stride + colFirst * 4;
      if (wt === 0) continue;
      for (let i = 0; i < n; i++) acc[i] += src[row + i] * wt;
    }
    const o = yy * n;
    for (let i = 0; i < n; i++) out[o + i] = clip8(acc[i]);
  }
  return out;
}

/**
 * ImagingResample with the Lanczos filter on any 4-channel image (Pillow runs it on
 * premultiplied RGBa). box is (x0, y0, x1, y1) in source pixels, rounded to C floats.
 */
export function resample(img: Pixels, width: number, height: number, box?: [number, number, number, number]): Pixels {
  const [b0, b1, b2, b3] = (box ?? [0, 0, img.width, img.height]).map(f32);
  if (width === img.width && height === img.height && b0 === 0 && b1 === 0 && b2 === width && b3 === height) return copy(img);
  // Pillow compares the box's right/bottom edge with the *output* size here.
  const needH = width !== img.width || b0 !== 0 || b2 !== width;
  const needV = height !== img.height || b1 !== 0 || b3 !== height;
  const ch = coeffs(img.width, b0, b2, width), cv = coeffs(img.height, b1, b3, height);
  const src = bytes(img), W = img.width, H = img.height;
  // Pillow 13 runs the vertical pass first when it shrinks the height clearly more than the width.
  if (needH && needV && height < H && H - height > 2 * (W - width)) {
    const first = ch.bounds[0], last = ch.bounds[width * 2 - 2] + ch.bounds[width * 2 - 1];
    const tmp = vertical(src, W, first, last - first, height, cv, 0);
    return wrap(width, height, horizontal(tmp, last - first, 0, width, height, ch, first));
  }
  if (needH) {
    const first = cv.bounds[0], last = cv.bounds[height * 2 - 2] + cv.bounds[height * 2 - 1];
    const tmp = horizontal(src, W, first, width, last - first, ch, 0);
    return wrap(width, needV ? height : H, needV ? vertical(tmp, width, 0, width, height, cv, first) : tmp);
  }
  return needV ? wrap(W, height, vertical(src, W, 0, W, height, cv, 0)) : copy(img);
}

function wrap(width: number, height: number, data: Uint8Array): Pixels {
  return { width, height, data: new Uint8ClampedArray(data.buffer, data.byteOffset, data.length) };
}

/** Image.resize(size, LANCZOS, box) on an RGBA image (premultiplied around the resample). */
export function resize(img: Pixels, width: number, height: number, box?: [number, number, number, number]): Pixels {
  const b = box ?? [0, 0, img.width, img.height];
  if (width === img.width && height === img.height && b[0] === 0 && b[1] === 0 && b[2] === img.width && b[3] === img.height) return copy(img);
  return unpremultiply(resample(premultiply(img), width, height, box));
}

/** The 'size' step with fit 'contain': the largest size inside w x h keeping the aspect ratio. */
export function contain(img: Pixels, w: number, h: number): Pixels {
  const scale = Math.min(w / img.width, h / img.height);
  const dw = Math.max(1, Math.trunc(img.width * scale + 0.5)), dh = Math.max(1, Math.trunc(img.height * scale + 0.5));
  return resize(img, dw, dh);
}

/** ImageOps.fit(img, (w, h), LANCZOS): crop the centre to the aspect ratio, then resize ('cover'). */
export function cover(img: Pixels, w: number, h: number): Pixels {
  const liveW = img.width, liveH = img.height;
  const liveRatio = liveW / liveH, outRatio = w / h;
  let cw: number, chh: number;
  if (liveRatio === outRatio) [cw, chh] = [liveW, liveH];
  else if (liveRatio >= outRatio) [cw, chh] = [outRatio * liveH, liveH];
  else [cw, chh] = [liveW, liveW / outRatio];
  const left = (liveW - cw) * 0.5, top = (liveH - chh) * 0.5;
  return resize(img, w, h, [left, top, left + cw, top + chh]);
}
export const fit = cover;

/* ---------- geometry ---------- */

/** crop_box in images.py (same as cropBox in render/canvas.ts). */
export function cropBox(width: number, height: number, r: { left: number; top: number; w: number; h: number }) {
  const left = Math.min(Math.floor(r.left / 100 * width + 0.5), width - 1);
  const top = Math.min(Math.floor(r.top / 100 * height + 0.5), height - 1);
  const right = Math.min(width, Math.max(left + 1, Math.floor((r.left + r.w) / 100 * width + 0.5)));
  const bottom = Math.min(height, Math.max(top + 1, Math.floor((r.top + r.h) / 100 * height + 0.5)));
  return { left, top, width: right - left, height: bottom - top };
}

/** The 'crop' step: percentages of the image. */
export function crop(img: Pixels, r: { left: number; top: number; w: number; h: number }): Pixels {
  const b = cropBox(img.width, img.height, r), out = blank(b.width, b.height);
  for (let y = 0; y < b.height; y++) {
    const s = ((b.top + y) * img.width + b.left) * 4;
    out.data.set(img.data.subarray(s, s + b.width * 4), y * b.width * 4);
  }
  return out;
}

/** Transpose.ROTATE_270: a quarter turn clockwise. */
export function turn(img: Pixels): Pixels {
  const { width: w, height: h } = img, out = blank(h, w);
  const s = new Uint32Array(img.data.buffer, img.data.byteOffset, w * h), d = new Uint32Array(out.data.buffer);
  for (let y = 0; y < w; y++) for (let x = 0; x < h; x++) d[y * h + x] = s[(h - 1 - x) * w + y];
  return out;
}

/** ImageOps.mirror: left to right. */
export function flip(img: Pixels): Pixels {
  const { width: w, height: h } = img, out = blank(w, h);
  const s = new Uint32Array(img.data.buffer, img.data.byteOffset, w * h), d = new Uint32Array(out.data.buffer);
  for (let y = 0; y < h; y++) for (let x = 0, r = y * w; x < w; x++) d[r + x] = s[r + w - 1 - x];
  return out;
}

/* ---------- colour ---------- */

/** Python's round(): halves go to the even neighbour. */
function pyRound(x: number) {
  const f = Math.floor(x), d = x - f;
  return d < 0.5 ? f : d > 0.5 ? f + 1 : f % 2 === 0 ? f : f + 1;
}

/** The table images.py builds for bright / contrast / invert, clamped like Image.point. */
export function levelsTable(kind: 'bright' | 'contrast' | 'invert', amount = 100) {
  const factor = kind === 'invert' ? -1 : amount / 100, pivot = kind === 'bright' ? 0 : 127.5;
  const lut = new Uint8Array(256);
  for (let i = 0; i < 256; i++) {
    const v = pyRound(pivot + (i - pivot) * factor);
    lut[i] = v < 0 ? 0 : v > 255 ? 255 : v;
  }
  return lut;
}

/** The 'bright', 'contrast' and 'invert' steps: one table on R, G and B; alpha unchanged. */
export function levels(img: Pixels, kind: 'bright' | 'contrast' | 'invert', amount = 100): Pixels {
  const lut = levelsTable(kind, amount), out = blank(img.width, img.height), s = bytes(img), d = bytes(out);
  for (let i = 0; i < s.length; i += 4) {
    d[i] = lut[s[i]]; d[i + 1] = lut[s[i + 1]]; d[i + 2] = lut[s[i + 2]]; d[i + 3] = s[i + 3];
  }
  return out;
}

/**
 * One row of ImagingConvertMatrix (Matrix.c): `float v = m0*r + m1*g + m2*b + m3 + 0.5`, clipped and
 * truncated. Builds of Pillow 13 for arm64 (macOS clang and Linux gcc wheels, both checked) contract
 * the products into fused multiply-adds: fma(m2, b, fma(m0, r, m1 * g)). m * channel and these sums
 * are exact in double, so one Math.fround per step is a correctly rounded float fma.
 */
function fusedRow(m0: number, m1: number, m2: number, m3: number, r: number, g: number, b: number) {
  const v = f32(f32(f32(m2 * b + f32(m0 * r + f32(m1 * g))) + m3) + 0.5);
  return v <= 0 ? 0 : v >= 255 ? 255 : v | 0;
}

/** The same row rounded after every float product and sum (a build without FMA contraction). */
function separateRow(m0: number, m1: number, m2: number, m3: number, r: number, g: number, b: number) {
  const v = f32(f32(f32(f32(f32(m0 * r) + f32(m1 * g)) + f32(m2 * b)) + m3) + 0.5);
  return v <= 0 ? 0 : v >= 255 ? 255 : v | 0;
}

let matrixRow = fusedRow;

/**
 * Pick the float rounding of 'sat' and 'mono' (they differ by 1 on about 1 pixel in 10,000):
 * true (default) for a server whose Pillow fuses multiply-adds, as the arm64 wheels do. Check a
 * server with scripts/pixel_fixtures.py (`fused_matrix` in the manifest).
 */
export function setFusedMatrix(on: boolean) {
  matrixRow = on ? fusedRow : separateRow;
}

/** The 'sat' step: convert('RGB', matrix) with the matrix of images.py; alpha kept. */
export function saturate(img: Pixels, amount: number): Pixels {
  const f = amount / 100, w = [.213 * (1 - f), .715 * (1 - f), .072 * (1 - f), 0];
  const m = new Float32Array(12);
  for (let i = 0; i < 3; i++) for (let j = 0; j < 4; j++) m[i * 4 + j] = w[j] + (i === j ? f : 0);
  const out = blank(img.width, img.height), s = bytes(img), d = bytes(out);
  for (let i = 0; i < s.length; i += 4) {
    const r = s[i], g = s[i + 1], b = s[i + 2];
    d[i] = matrixRow(m[0], m[1], m[2], m[3], r, g, b);
    d[i + 1] = matrixRow(m[4], m[5], m[6], m[7], r, g, b);
    d[i + 2] = matrixRow(m[8], m[9], m[10], m[11], r, g, b);
    d[i + 3] = s[i + 3];
  }
  return out;
}

/** The 'mono' step: convert('L', (0.2126, 0.7152, 0.0722, 0)); alpha kept. */
export function mono(img: Pixels): Pixels {
  const m0 = f32(0.2126), m1 = f32(0.7152), m2 = f32(0.0722);
  const out = blank(img.width, img.height), s = bytes(img), d = bytes(out);
  for (let i = 0; i < s.length; i += 4) {
    const v = matrixRow(m0, m1, m2, 0, s[i], s[i + 1], s[i + 2]);
    d[i] = v; d[i + 1] = v; d[i + 2] = v; d[i + 3] = s[i + 3];
  }
  return out;
}

/** Image.alpha_composite(dst, src) (AlphaComposite.c): src over dst, same sizes. */
export function alphaComposite(dst: Pixels, src: Pixels): Pixels {
  if (dst.width !== src.width || dst.height !== src.height) throw new Error('alphaComposite: images do not match');
  const out = blank(dst.width, dst.height), a = bytes(dst), b = bytes(src), d = bytes(out);
  for (let i = 0; i < a.length; i += 4) {
    const sa = b[i + 3];
    if (sa === 0) {
      d[i] = a[i]; d[i + 1] = a[i + 1]; d[i + 2] = a[i + 2]; d[i + 3] = a[i + 3];
      continue;
    }
    // 7 extra bits of precision; all values fit in 32 bits unsigned (exact as doubles).
    const outa255 = sa * 255 + a[i + 3] * (255 - sa);
    const coef1 = Math.floor(sa * 255 * 255 * 128 / outa255), coef2 = 255 * 128 - coef1;
    let t = b[i] * coef1 + a[i] * coef2 + 16384; d[i] = Math.floor((Math.floor(t / 256) + t) / 256) >>> 7;
    t = b[i + 1] * coef1 + a[i + 1] * coef2 + 16384; d[i + 1] = Math.floor((Math.floor(t / 256) + t) / 256) >>> 7;
    t = b[i + 2] * coef1 + a[i + 2] * coef2 + 16384; d[i + 2] = Math.floor((Math.floor(t / 256) + t) / 256) >>> 7;
    t = outa255 + 128; d[i + 3] = ((t >> 8) + t) >> 8;
  }
  return out;
}

function parseColor(color: string): [number, number, number] {
  const m = /^#([0-9a-f]{6})$/i.exec(color);
  if (!m) throw new Error(`bad colour ${color}`);
  const n = parseInt(m[1], 16);
  return [n >> 16, (n >> 8) & 255, n & 255];
}

/** The 'bg' step: the image over an opaque colour. */
export function background(img: Pixels, color: string): Pixels {
  const [r, g, b] = parseColor(color), bg = blank(img.width, img.height), d = new Uint32Array(bg.data.buffer);
  const px = new Uint8Array([r, g, b, 255]);
  d.fill(new Uint32Array(px.buffer)[0]);
  return alphaComposite(bg, img);
}

/* ---------- blur and sharpen (BoxBlur.c, UnsharpMask.c) ---------- */

/** _gaussian_blur_radius: the extended box radius giving a Gaussian of this radius in `passes` passes. */
export function boxRadius(radius: number, passes = 3) {
  const r = f32(radius);
  const sigma2 = f32(f32(r * r) / passes);
  const L = f32(Math.sqrt(12.0 * sigma2 + 1.0));
  const l = f32(Math.floor((L - 1.0) / 2.0));
  let a = f32(f32(2 * l + 1) * f32(f32(l * f32(l + 1)) - f32(3 * sigma2)));
  a = f32(a / f32(6 * f32(sigma2 - f32(f32(l + 1) * f32(l + 1)))));
  return f32(l + a);
}

/** ImagingHorizontalBoxBlur in place on every row of a w x h 4-channel buffer. */
function boxRows(buf: Uint8Array, w: number, h: number, floatRadius: number, line: Uint8Array) {
  const radius = Math.trunc(floatRadius);
  const ww = Math.trunc(f32(16777216 / f32(f32(floatRadius * 2) + 1)));
  const fw = Math.trunc((16777216 - (radius * 2 + 1) * ww) / 2);
  const lastx = w - 1, edgeA = Math.min(radius + 1, w);
  for (let y = 0; y < h; y++) {
    const row = y * w * 4;
    // Window for x = -1: pixel 0 repeated radius + 1 times, then pixels 0 .. radius - 1 (edge repeated).
    const first = row, last = row + lastx * 4;
    let a0 = buf[first] * (radius + 1), a1 = buf[first + 1] * (radius + 1);
    let a2 = buf[first + 2] * (radius + 1), a3 = buf[first + 3] * (radius + 1);
    for (let x = 0; x < edgeA - 1; x++) {
      const p = row + x * 4;
      a0 += buf[p]; a1 += buf[p + 1]; a2 += buf[p + 2]; a3 += buf[p + 3];
    }
    const rest = radius - edgeA + 1;
    a0 += buf[last] * rest; a1 += buf[last + 1] * rest; a2 += buf[last + 2] * rest; a3 += buf[last + 3] * rest;
    for (let x = 0; x <= lastx; x++) {
      let s = x - radius - 1; if (s < 0) s = 0;
      let ad = x + radius; if (ad > lastx) ad = lastx;
      let fr = x + radius + 1; if (fr > lastx) fr = lastx;
      s = row + s * 4; ad = row + ad * 4; fr = row + fr * 4;
      a0 += buf[ad] - buf[s]; a1 += buf[ad + 1] - buf[s + 1]; a2 += buf[ad + 2] - buf[s + 2]; a3 += buf[ad + 3] - buf[s + 3];
      const o = x * 4;
      line[o] = (a0 * ww + (buf[s] + buf[fr]) * fw + 8388608) / 16777216;
      line[o + 1] = (a1 * ww + (buf[s + 1] + buf[fr + 1]) * fw + 8388608) / 16777216;
      line[o + 2] = (a2 * ww + (buf[s + 2] + buf[fr + 2]) * fw + 8388608) / 16777216;
      line[o + 3] = (a3 * ww + (buf[s + 3] + buf[fr + 3]) * fw + 8388608) / 16777216;
    }
    buf.set(line.subarray(0, w * 4), row);
  }
}

function transpose(src: Uint8Array, w: number, h: number) {
  const s = new Uint32Array(src.buffer, src.byteOffset, w * h), d = new Uint32Array(w * h);
  const B = 32;
  for (let y0 = 0; y0 < h; y0 += B) {
    const y1 = Math.min(h, y0 + B);
    for (let x0 = 0; x0 < w; x0 += B) {
      const x1 = Math.min(w, x0 + B);
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) d[x * h + y] = s[y * w + x];
    }
  }
  return new Uint8Array(d.buffer);
}

/** ImagingGaussianBlur(radius, radius, passes) on any 4-channel image, as is (no premultiplying). */
export function gaussianBlurRaw(img: Pixels, radius: number, passes = 3): Pixels {
  if (radius === 0) return copy(img);
  const r = boxRadius(radius, passes), { width: w, height: h } = img;
  const line = new Uint8Array(Math.max(w, h) * 4);
  let buf = new Uint8Array(bytes(img));
  if (r !== 0) {
    for (let i = 0; i < passes; i++) boxRows(buf, w, h, r, line);
    const t = transpose(buf, w, h);
    for (let i = 0; i < passes; i++) boxRows(t, h, w, r, line);
    buf = transpose(t, h, w);
  }
  return { width: w, height: h, data: new Uint8ClampedArray(buf.buffer) };
}

/** The 'blur' step: GaussianBlur on the premultiplied image. */
export function gaussianBlur(img: Pixels, radius: number): Pixels {
  return unpremultiply(gaussianBlurRaw(premultiply(img), radius));
}

/** The 'sharpen' step: UnsharpMask(2, amount, 0) on RGB; alpha kept. */
export function unsharp(img: Pixels, amount: number, radius = 2, threshold = 0): Pixels {
  // Pillow sharpens an RGB copy (alpha byte 255), so blur the colours with alpha set opaque.
  const rgb = copy(img), c = bytes(rgb);
  for (let i = 3; i < c.length; i += 4) c[i] = 255;
  const blurred = bytes(gaussianBlurRaw(rgb, radius)), s = bytes(img);
  for (let i = 0; i < c.length; i += 4) {
    for (let j = i; j < i + 3; j++) {
      const diff = c[j] - blurred[j];
      if (Math.abs(diff) > threshold) {
        const v = c[j] + Math.trunc(diff * amount / 100);
        blurred[j] = v <= 0 ? 0 : v >= 255 ? 255 : v;
      } else blurred[j] = c[j];
    }
    blurred[i + 3] = s[i + 3];
  }
  return { width: img.width, height: img.height, data: new Uint8ClampedArray(blurred.buffer) };
}

/* ---------- steps ---------- */

/** Same as forkframe.ops.images.apply. Watermark steps call `mark` (throw if missing). */
export function applySteps(img: Pixels, steps: ImageJobStep[], mark?: Marker): Pixels {
  let out = img;
  for (const step of steps) {
    switch (step.type) {
      case 'turn': out = turn(out); break;
      case 'flip': out = flip(out); break;
      case 'bg': out = background(out, step.color); break;
      case 'bright': case 'contrast': out = levels(out, step.type, step.amount ?? 100); break;
      case 'invert': out = levels(out, 'invert'); break;
      case 'sat': out = saturate(out, step.amount); break;
      case 'blur': out = gaussianBlur(out, step.radius); break;
      case 'sharpen': out = unsharp(out, step.amount); break;
      case 'mono': out = mono(out); break;
      case 'crop': out = crop(out, step); break;
      case 'size': out = step.fit === 'cover' ? cover(out, step.w, step.h) : contain(out, step.w, step.h); break;
      case 'watermark':
        if (!mark) throw new Error('A watermark step needs a marker.');
        out = mark(out, step);
        break;
      default: throw new Error(`Unknown step ${(step as { type: string }).type}`);
    }
  }
  return out === img ? copy(img) : out;
}

/** JPEG preparation in images.encode: paste onto white using alpha as mask; returns RGBA with alpha 255. */
export function flattenWhite(img: Pixels): Pixels {
  const out = blank(img.width, img.height), s = bytes(img), d = bytes(out);
  for (let i = 0; i < s.length; i += 4) {
    const m = s[i + 3], inv = 255 - m;
    let t = 255 * inv + s[i] * m + 128; d[i] = ((t >> 8) + t) >> 8;
    t = 255 * inv + s[i + 1] * m + 128; d[i + 1] = ((t >> 8) + t) >> 8;
    t = 255 * inv + s[i + 2] * m + 128; d[i + 2] = ((t >> 8) + t) >> 8;
    d[i + 3] = 255;
  }
  return out;
}
