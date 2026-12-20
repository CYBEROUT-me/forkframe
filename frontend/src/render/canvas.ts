/**
 * Image processing in the browser. Results must match forkframe.ops.images.render,
 * which the tests compare pixel by pixel.
 */
import type { Fit, ImageJobStep } from '../graph/types';

export type Picture = HTMLCanvasElement | ImageBitmap;
type Size = { w: number; h: number; fit: Fit };
type Effect = Extract<ImageJobStep, { type: 'watermark' }>;
type Crop = { left: number; top: number; w: number; h: number };

/**
 * A crop in pixels of a width × height image from percentages: edges rounded half up,
 * at least 1 × 1, inside the image. Same as crop_box in forkframe/ops/images.py.
 */
export function cropBox(width: number, height: number, r: Crop) {
  const left = Math.min(Math.floor(r.left / 100 * width + 0.5), width - 1);
  const top = Math.min(Math.floor(r.top / 100 * height + 0.5), height - 1);
  const right = Math.min(width, Math.max(left + 1, Math.floor((r.left + r.w) / 100 * width + 0.5)));
  const bottom = Math.min(height, Math.max(top + 1, Math.floor((r.top + r.h) / 100 * height + 0.5)));
  return { left, top, width: right - left, height: bottom - top };
}

export function canvas(w: number, h: number) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

/** The built-in sample image. */
export function demo() {
  const c = canvas(1800, 1200);
  const g = c.getContext('2d')!;
  const bg = g.createLinearGradient(0, 0, 1600, 1200);
  bg.addColorStop(0, '#f6e9d5');
  bg.addColorStop(1, '#ff865d');
  g.fillStyle = bg;
  g.fillRect(0, 0, c.width, c.height);
  g.fillStyle = '#ff5923';
  g.beginPath();
  g.arc(1060, 450, 337, 0, Math.PI * 2);
  g.fill();
  for (let i = 0; i < 135; i++) {
    g.beginPath();
    g.moveTo(0, 430 + i * 5);
    g.bezierCurveTo(600, 10 + i * 5, 960, 1460 - i * 2, 1800, 500 + i * 4);
    g.strokeStyle = '#242739';
    g.lineWidth = 3.4;
    g.stroke();
  }
  g.fillStyle = '#202439';
  g.font = 'bold 76px Arial';
  g.fillText('ORBIT   /   01', 80, 130);
  return c;
}

/** Resize like Pillow: contain keeps the ratio, cover crops the center. `limit` caps preview size. */
export function draw(img: Picture, r: Size & { fmt?: string; mono?: boolean }, limit = 4096) {
  const f = Math[r.fit === 'cover' ? 'max' : 'min'](r.w / img.width, r.h / img.height);
  const w = r.fit === 'cover' ? r.w : Math.max(1, Math.round(img.width * f));
  const h = r.fit === 'cover' ? r.h : Math.max(1, Math.round(img.height * f));
  const z = Math.min(1, limit / Math.max(w, h));
  const c = canvas(Math.max(1, Math.round(w * z)), Math.max(1, Math.round(h * z)));
  const g = c.getContext('2d')!;
  if (r.fmt === 'jpeg') { g.fillStyle = 'white'; g.fillRect(0, 0, c.width, c.height); }
  if (r.mono) g.filter = 'grayscale(1)';
  g.imageSmoothingQuality = 'high';
  const a = img.width * f * z;
  const b = img.height * f * z;
  if (r.fit === 'contain') g.drawImage(img, 0, 0, c.width, c.height);
  else g.drawImage(img, (c.width - a) / 2, (c.height - b) / 2, a, b);
  return { c, w, h };
}

/** Extend edge pixels by p so blur does not fade the borders (Pillow clamps edges too). */
function spread(cur: Picture, p: number) {
  const w = cur.width, h = cur.height, c = canvas(w + 2 * p, h + 2 * p), g = c.getContext('2d')!;
  g.imageSmoothingEnabled = false;
  g.drawImage(cur, p, p);
  g.drawImage(cur, 0, 0, 1, h, 0, p, p, h);
  g.drawImage(cur, w - 1, 0, 1, h, p + w, p, p, h);
  g.drawImage(cur, 0, 0, w, 1, p, 0, w, p);
  g.drawImage(cur, 0, h - 1, w, 1, p, p + h, w, p);
  for (const [sx, sy, x, y] of [[0, 0, 0, 0], [w - 1, 0, p + w, 0], [0, h - 1, 0, p + h], [w - 1, h - 1, p + w, p + h]]) {
    g.drawImage(cur, sx, sy, 1, 1, x, y, p, p);
  }
  return c;
}

function blurred(cur: Picture, sigma: number) {
  const c = canvas(cur.width, cur.height), g = c.getContext('2d', { willReadFrequently: true })!;
  const p = Math.ceil(sigma * 3) + 1, e = spread(cur, p);
  g.filter = 'blur(' + sigma + 'px)';
  g.drawImage(e, -p, -p);
  e.width = 1;
  return c;
}

function sharpen(cur: Picture, amount: number, sigma: number) {
  const c = canvas(cur.width, cur.height), g = c.getContext('2d', { willReadFrequently: true })!;
  g.drawImage(cur, 0, 0);
  const b = blurred(cur, sigma);
  const soft = b.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
  const img = g.getImageData(0, 0, c.width, c.height), d = img.data, f = amount / 100;
  for (let i = 0; i < d.length; i++) if ((i & 3) !== 3) d[i] += (d[i] - soft[i]) * f;
  g.putImageData(img, 0, 0);
  b.width = 1;
  return c;
}

function watermark(cur: Picture, r: Effect, unit: number, k: number) {
  const c = canvas(cur.width, cur.height), g = c.getContext('2d')!;
  const px = Math.max(4, Math.round(unit * r.size / 100)) * k, gap = px / 2;
  g.drawImage(cur, 0, 0);
  g.font = px + 'px sans-serif';
  g.fillStyle = r.color;
  g.globalAlpha = r.opacity / 100;
  const m = g.measureText(r.text), L = m.actualBoundingBoxLeft, T = m.actualBoundingBoxAscent;
  const w = L + m.actualBoundingBoxRight, h = T + m.actualBoundingBoxDescent;
  const put = (x: number, y: number) => g.fillText(r.text, x + L, y + T);
  if (r.pos === 'tile') {
    const sx = w + px * 2, sy = h + px * 2;
    for (let y = gap, row = 0; y < c.height; y += sy, row++) {
      for (let x = gap - (row % 2 ? sx / 2 : 0); x < c.width; x += sx) put(x, y);
    }
  } else {
    put(
      r.pos === 'center' ? (c.width - w) / 2 : r.pos[1] === 'l' ? gap : c.width - gap - w,
      r.pos === 'center' ? (c.height - h) / 2 : r.pos[0] === 't' ? gap : c.height - gap - h,
    );
  }
  return c;
}

const filters = { bright: 'brightness', contrast: 'contrast', sat: 'saturate' } as const;

/**
 * Run image steps. With a limit, work on a downscaled copy for previews:
 * effects are scaled by the ratio between preview and true size.
 */
export function execute(img: Picture, steps: ImageJobStep[], fmt?: string | null, limit = Infinity, start = 512): HTMLCanvasElement {
  let cur: Picture = img, tw = img.width, th = img.height;
  const replace = (next: HTMLCanvasElement) => {
    if (cur !== img) (cur as HTMLCanvasElement).width = 1;
    cur = next;
  };
  // Previews start from a copy of at most `start` px (512 for cards); smaller images are used as they are.
  if (limit < Infinity && Math.max(img.width, img.height) > start) replace(draw(img, { w: start, h: start, fit: 'contain' }, limit).c);
  for (const r of steps) {
    if (r.type === 'size') {
      const f = Math.min(r.w / tw, r.h / th);
      [tw, th] = r.fit === 'cover' ? [r.w, r.h] : [Math.max(1, Math.round(tw * f)), Math.max(1, Math.round(th * f))];
      replace(draw(cur, r, limit).c);
      continue;
    }
    const k = cur.width / tw, q = cur.height / th;
    if (r.type === 'crop') {
      // The box is found on the true size; a downscaled preview cuts the same share of its pixels.
      const b = cropBox(tw, th, r);
      [tw, th] = [b.width, b.height];
      const c = canvas(Math.max(1, Math.round(b.width * k)), Math.max(1, Math.round(b.height * q))), g = c.getContext('2d')!;
      g.imageSmoothingQuality = 'high';
      g.drawImage(cur, b.left * k, b.top * q, b.width * k, b.height * q, 0, 0, c.width, c.height);
      replace(c);
      continue;
    }
    if (r.type === 'blur') { replace(blurred(cur, r.radius * k)); continue; }
    if (r.type === 'sharpen') { replace(sharpen(cur, r.amount, 2 * k)); continue; }
    if (r.type === 'watermark') { replace(watermark(cur, r, Math.min(tw, th), k)); continue; }
    if (r.type === 'turn') [tw, th] = [th, tw];
    const rot = r.type === 'turn';
    const c = canvas(rot ? cur.height : cur.width, rot ? cur.width : cur.height), g = c.getContext('2d')!;
    if (rot) g.setTransform(0, 1, -1, 0, c.width, 0);
    if (r.type === 'flip') g.setTransform(-1, 0, 0, 1, c.width, 0);
    if (r.type === 'bg') { g.fillStyle = r.color; g.fillRect(0, 0, c.width, c.height); }
    if (r.type === 'invert') g.filter = 'invert(1)';
    if (r.type === 'bright' || r.type === 'contrast' || r.type === 'sat') g.filter = filters[r.type] + '(' + r.amount + '%)';
    if (r.type === 'mono') g.filter = 'grayscale(1)';
    g.drawImage(cur, 0, 0);
    replace(c);
  }
  if (cur === img || fmt === 'jpeg') {
    const c = canvas(cur.width, cur.height), g = c.getContext('2d')!;
    if (fmt === 'jpeg') { g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); }
    g.drawImage(cur, 0, 0);
    replace(c);
  }
  return cur as HTMLCanvasElement;
}

type Sized = { type: string; w?: number; h?: number; fit?: Fit; left?: number; top?: number };

/** Output size of a chain without rendering it. */
export function sizeAfter(base: { width: number; height: number }, steps: Sized[]) {
  let { width: w, height: h } = base;
  for (const r of steps) {
    if (r.type === 'turn') [w, h] = [h, w];
    if (r.type === 'crop') ({ width: w, height: h } = cropBox(w, h, r as Crop));
    if (r.type === 'size') {
      const f = Math.min(r.w! / w, r.h! / h);
      [w, h] = r.fit === 'cover' ? [r.w!, r.h!] : [Math.max(1, Math.round(w * f)), Math.max(1, Math.round(h * f))];
    }
  }
  return { width: w, height: h };
}

export function measure(base: { width: number; height: number }, steps: Sized[]) {
  const { width, height } = sizeAfter(base, steps);
  return width + ' × ' + height;
}

export function paint(el: HTMLCanvasElement, c: HTMLCanvasElement) {
  el.width = c.width;
  el.height = c.height;
  el.getContext('2d')!.drawImage(c, 0, 0);
}

export const toBlob = (c: HTMLCanvasElement, type: string, quality?: number) =>
  new Promise<Blob | null>((resolve) => c.toBlob(resolve, type, quality));
