/** Crop boxes in percent: tidy, aspect presets and dragging. Shared by the editor and the home page. */
import type { GraphNode } from '../graph/types';

export type Box = { left: number; top: number; w: number; h: number };
export type Ratio = NonNullable<GraphNode['ratio']>;

export const ASPECTS: Ratio[] = ['1:1', '4:5', '3:2', '16:9', '9:16'];
export const HANDLES = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'] as const;
export const at: Record<string, [number, number]> = { nw: [0, 0], n: [50, 0], ne: [100, 0], e: [100, 50], se: [100, 100], s: [50, 100], sw: [0, 100], w: [0, 50] };

export const round = (v: number) => Math.round(v * 100) / 100;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
export const parts = (r: string) => r.split(':').map(Number);

/** Rounded to 0.01 % and kept inside the image, at least 1 % on each side. */
export function tidy(b: Box): Box {
  const w = round(clamp(b.w, 1, 100)), h = round(clamp(b.h, 1, 100));
  const left = round(clamp(b.left, 0, 100 - w)), top = round(clamp(b.top, 0, 100 - h));
  return { left, top, w: Math.min(w, round(100 - left)), h: Math.min(h, round(100 - top)) };
}

/** The largest centered box of a ratio on a width × height image. */
export function largest(ratio: string, width: number, height: number): Box {
  const [a, b] = parts(ratio);
  const wide = width / height > a / b;
  const w = wide ? (a / b) * height / width * 100 : 100, h = wide ? 100 : (b / a) * width / height * 100;
  return tidy({ left: (100 - w) / 2, top: (100 - h) / 2, w, h });
}

/** Move (handle '') or resize from box s by dx, dy percent. f converts a width in % to the height in % for the locked ratio. */
export function drag(s: Box, handle: string, dx: number, dy: number, f: number | null): Box {
  if (!handle) return { ...s, left: clamp(s.left + dx, 0, 100 - s.w), top: clamp(s.top + dy, 0, 100 - s.h) };
  let L = s.left, T = s.top, R = s.left + s.w, B = s.top + s.h;
  if (handle.includes('w')) L = clamp(L + dx, 0, R - 1);
  if (handle.includes('e')) R = clamp(R + dx, L + 1, 100);
  if (handle.includes('n')) T = clamp(T + dy, 0, B - 1);
  if (handle.includes('s')) B = clamp(B + dy, T + 1, 100);
  if (!f) return { left: L, top: T, w: R - L, h: B - T };
  // Locked: the width leads (the height for the top and bottom handles); the opposite sides stay put.
  const vertical = handle === 'n' || handle === 's';
  let w = R - L, h = B - T;
  if (vertical) w = h / f; else h = w * f;
  const k = Math.min(1, (handle.includes('w') ? R : 100 - L) / w, (handle.includes('n') ? B : 100 - T) / h);
  w *= k; h *= k;
  if (w < 1) { h /= w; w = 1; }
  if (h < 1) { w /= h; h = 1; }
  if (handle.includes('w')) L = R - w;
  if (handle.includes('n')) T = B - h;
  return { left: L, top: T, w, h };
}


/** For a locked ratio: the height in % that goes with a width in %, on a width × height image. */
export const ratioFactor = (ratio: string, width: number, height: number) => { const [a, b] = parts(ratio); return (width / height) * (b / a); };
