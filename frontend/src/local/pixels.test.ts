/**
 * pixels.ts against Pillow: every fixture case (scripts/pixel_fixtures.py runs
 * forkframe.ops.images on the inputs) must match byte for byte.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { ImageJobStep } from '../graph/types';
import { alphaComposite, applySteps, cropBox, flattenWhite, levelsTable, setFusedMatrix, type Pixels } from './pixels';
import { cropBox as editorCropBox } from '../render/canvas';

interface Stored { w: number; h: number; offset: number }
interface Case extends Stored { name: string; input: string; steps: ImageJobStep[]; extra: string | null }
interface Manifest { fused_matrix: boolean; inputs: Record<string, Stored>; cases: Case[] }

const dir = new URL('./fixtures/', import.meta.url);
const manifest: Manifest = JSON.parse(readFileSync(new URL('manifest.json', dir), 'utf8'));
const blob = readFileSync(new URL('pixels.bin', dir));

function load(s: Stored): Pixels {
  const n = s.w * s.h * 4;
  return { width: s.w, height: s.h, data: new Uint8ClampedArray(blob.buffer.slice(blob.byteOffset + s.offset, blob.byteOffset + s.offset + n)) };
}

/** Where two images first differ, and by how much at most. */
function diff(a: Pixels, b: Pixels) {
  let max = 0, count = 0, first = -1;
  for (let i = 0; i < a.data.length; i++) {
    const d = Math.abs(a.data[i] - b.data[i]);
    if (d) { count++; if (first < 0) first = i; if (d > max) max = d; }
  }
  return { max, count, first: first < 0 ? null : { x: (first >> 2) % a.width, y: Math.floor((first >> 2) / a.width), channel: first & 3 } };
}

function run(c: Case) {
  const input = load(manifest.inputs[c.input]);
  let out = applySteps(input, c.steps);
  if (c.extra === 'jpeg') out = flattenWhite(out);
  else if (c.extra?.startsWith('over:')) out = alphaComposite(out, load(manifest.inputs[c.extra.slice(5)]));
  return out;
}

// 'sat' and 'mono' round like the Pillow build that made the fixtures (see setFusedMatrix).
setFusedMatrix(manifest.fused_matrix);

describe('pixels.ts matches Pillow (forkframe.ops.images)', () => {
  it('has fixtures', () => expect(manifest.cases.length).toBeGreaterThan(80));
  for (const c of manifest.cases) {
    it(c.name, () => {
      const input = load(manifest.inputs[c.input]);
      const before = new Uint8ClampedArray(input.data);
      let out = applySteps(input, c.steps);
      if (c.extra === 'jpeg') out = flattenWhite(out);
      else if (c.extra?.startsWith('over:')) out = alphaComposite(out, load(manifest.inputs[c.extra.slice(5)]));
      expect(input.data).toEqual(before); // inputs are never changed in place
      expect([out.width, out.height]).toEqual([c.w, c.h]);
      expect(out.data.length).toBe(c.w * c.h * 4);
      const expected = load(c);
      expect(diff(out, expected)).toEqual({ max: 0, count: 0, first: null });
    });
  }
});

describe('pixels.ts details', () => {
  it('tells fused from separate matrix rounding with the ties fixture', () => {
    setFusedMatrix(!manifest.fused_matrix);
    try {
      for (const name of ['mono-ties', 'sat-ties-0']) {
        const c = manifest.cases.find((k) => k.name === name)!;
        expect(diff(run(c), load(c)).max).toBe(1);
      }
    } finally {
      setFusedMatrix(manifest.fused_matrix);
    }
  });

  it('rounds the levels table like Python (halves to even)', () => {
    // round(127.5 + (i - 127.5) * 0.5): i = 0 gives 63.75 -> 64; i = 1 gives 64.25 -> 64.
    const t = levelsTable('contrast', 50);
    expect([t[0], t[1], t[255]]).toEqual([64, 64, 191]);
    // bright 50: i * 0.5 -> 0.5 rounds to 0, 1.5 to 2, 2.5 to 2.
    const b = levelsTable('bright', 50);
    expect([b[1], b[3], b[5]]).toEqual([0, 2, 2]);
    expect(levelsTable('invert')[0]).toBe(255);
  });

  it('crops with the editor box', () => {
    for (const [w, h] of [[37, 23], [1, 1], [4000, 3]])
      for (const r of [{ left: 33.3, top: 12.5, w: 50, h: 60.1 }, { left: 99.9, top: 0, w: 0.1, h: 100 }])
        expect(cropBox(w, h, r)).toEqual(editorCropBox(w, h, r));
  });

  it('needs a marker for watermark steps', () => {
    const img = { width: 2, height: 2, data: new Uint8ClampedArray(16) };
    const step: ImageJobStep = { type: 'watermark', text: 'x', size: 10, opacity: 50, color: '#ffffff', pos: 'tl' };
    expect(() => applySteps(img, [step])).toThrow();
    const marked = applySteps(img, [step], (p) => ({ ...p, data: new Uint8ClampedArray(p.data).fill(7) }));
    expect(marked.data[0]).toBe(7);
  });

  it('returns a copy for no steps', () => {
    const img = { width: 1, height: 1, data: new Uint8ClampedArray([1, 2, 3, 4]) };
    const out = applySteps(img, []);
    expect(out.data).not.toBe(img.data);
    expect(Array.from(out.data)).toEqual([1, 2, 3, 4]);
  });
});
