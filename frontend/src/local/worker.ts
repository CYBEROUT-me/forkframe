/// <reference lib="webworker" />
/**
 * One image at a time, off the page's thread: decode, apply the steps with the server's math
 * (pixels.ts), encode. Several of these run side by side (pool.ts).
 */
import type { ImageJobStep } from '../graph/types';
import { alphaComposite, applySteps, flattenWhite, type Pixels } from './pixels';
import { encodePng } from './png';
import fontUrl from './aileron.ttf?url';

export type ImageJob =
  | { kind: 'render'; data: Blob; name: string; steps: ImageJobStep[]; fmt: string; q: number }
  | { kind: 'dims'; data: Blob; name: string };

export type Reply = { id: number; ok: true; value: Blob | [number, number] } | { id: number; ok: false; error: string; user: boolean };

/** A message meant for the person running the workflow. */
class UserError extends Error {}

const MAX_PIXELS = 24_000_000;
const scope = self as unknown as DedicatedWorkerGlobalScope;

// The server draws watermarks with Pillow's built-in font, Aileron Regular; so do we.
const fontReady = (async () => {
  try {
    const fonts = (scope as unknown as { fonts?: FontFaceSet }).fonts;
    if (!fonts) return;
    const face = new FontFace('Aileron', await (await fetch(fontUrl)).arrayBuffer());
    fonts.add(await face.load());
  } catch {
    // Falls back to the system's sans-serif.
  }
})();

const isTiff = (name: string) => /\.tiff?$/i.test(name);
const isHeic = (name: string) => /\.hei[cf]$/i.test(name);

function checkSize(w: number, h: number) {
  if (w * h > MAX_PIXELS) throw new UserError('Image exceeds 24 MP.');
}

async function decodeTiff(data: Blob): Promise<Pixels> {
  const UTIF = await import('utif2');
  const buf = await data.arrayBuffer();
  const [ifd] = UTIF.decode(buf);
  if (!ifd) throw Error('Not a TIFF');
  checkSize(ifd.width, ifd.height);
  UTIF.decodeImage(buf, ifd);
  return { width: ifd.width, height: ifd.height, data: new Uint8ClampedArray(UTIF.toRGBA8(ifd).buffer as ArrayBuffer) };
}

/** Upright RGBA, as the server's open_image. */
async function decode(data: Blob, name: string): Promise<Pixels> {
  let bitmap: ImageBitmap;
  try {
    // No premultiplyAlpha: 'none': WebKit then counts the alpha twice when the bitmap is drawn.
    bitmap = await createImageBitmap(data, { imageOrientation: 'from-image', colorSpaceConversion: 'none' });
  } catch {
    if (isTiff(name)) return decodeTiff(data);
    if (isHeic(name)) throw new UserError('This browser cannot open HEIC photos. Use Safari, or Forkframe on your computer.');
    throw Error('Cannot decode');
  }
  try {
    checkSize(bitmap.width, bitmap.height);
    const c = new OffscreenCanvas(bitmap.width, bitmap.height);
    const g = c.getContext('2d', { willReadFrequently: true })!;
    g.drawImage(bitmap, 0, 0);
    const out = g.getImageData(0, 0, c.width, c.height);
    return { width: out.width, height: out.height, data: out.data };
  } finally {
    bitmap.close();
  }
}

async function size(data: Blob, name: string): Promise<[number, number]> {
  try {
    const bitmap = await createImageBitmap(data, { imageOrientation: 'from-image' });
    const dims: [number, number] = [bitmap.width, bitmap.height];
    bitmap.close();
    return dims;
  } catch {
    const img = await decode(data, name);
    return [img.width, img.height];
  }
}

type Mark = Extract<ImageJobStep, { type: 'watermark' }>;

/** forkframe.ops.images.watermark: text on a clear layer, composited over the image. */
function watermark(img: Pixels, step: Mark): Pixels {
  const px = Math.max(4, Math.round(Math.min(img.width, img.height) * step.size / 100));
  const c = new OffscreenCanvas(img.width, img.height);
  const g = c.getContext('2d', { willReadFrequently: true })!;
  g.font = px + 'px Aileron, sans-serif';
  g.fillStyle = step.color;
  g.globalAlpha = Math.round(255 * step.opacity / 100) / 255;
  const m = g.measureText(step.text);
  const left = -m.actualBoundingBoxLeft, top = -m.actualBoundingBoxAscent;
  const w = m.actualBoundingBoxRight - left, h = m.actualBoundingBoxDescent - top, gap = px / 2;
  const put = (x: number, y: number) => g.fillText(step.text, x - left, y - top);
  if (step.pos === 'tile') {
    const sx = w + px * 2, sy = h + px * 2;
    for (let y = gap, row = 0; y < img.height; y += sy, row++) {
      for (let x = gap - (row % 2 ? sx / 2 : 0); x < img.width; x += sx) put(x, y);
    }
  } else {
    put(
      step.pos === 'center' ? (img.width - w) / 2 : step.pos[1] === 'l' ? gap : img.width - gap - w,
      step.pos === 'center' ? (img.height - h) / 2 : step.pos[0] === 't' ? gap : img.height - gap - h,
    );
  }
  const layer = g.getImageData(0, 0, c.width, c.height);
  return alphaComposite(img, { width: layer.width, height: layer.height, data: layer.data });
}

let canvasWebp: Promise<boolean> | null = null;
/** Safari saves canvases as PNG when asked for WebP: it needs the bundled encoder. */
const webpWorks = () => (canvasWebp ??= new OffscreenCanvas(1, 1).convertToBlob({ type: 'image/webp' }).then((b) => b.type === 'image/webp', () => false));

function canvasOf(img: Pixels) {
  const c = new OffscreenCanvas(img.width, img.height);
  c.getContext('2d')!.putImageData(new ImageData(img.data as Uint8ClampedArray<ArrayBuffer>, img.width, img.height), 0, 0);
  return c;
}

async function encodeGif(img: Pixels): Promise<Blob> {
  const { GIFEncoder, quantize, applyPalette } = await import('gifenc');
  const palette = quantize(img.data, 256, { format: 'rgba4444', oneBitAlpha: true });
  const index = applyPalette(img.data, palette, 'rgba4444');
  const clear = palette.findIndex((p) => p[3] === 0);
  const gif = GIFEncoder();
  gif.writeFrame(index, img.width, img.height, { palette, transparent: clear >= 0, transparentIndex: Math.max(0, clear) });
  gif.finish();
  return new Blob([gif.bytes() as Uint8Array<ArrayBuffer>], { type: 'image/gif' });
}

/** forkframe.ops.images.encode. */
async function encode(img: Pixels, fmt: string, q: number): Promise<Blob> {
  if (fmt === 'png') return encodePng(img.data, img.width, img.height);
  if (fmt === 'jpeg') return canvasOf(flattenWhite(img)).convertToBlob({ type: 'image/jpeg', quality: q / 100 });
  if (fmt === 'webp') {
    if (await webpWorks()) return canvasOf(img).convertToBlob({ type: 'image/webp', quality: q / 100 });
    const { default: webp } = await import('@jsquash/webp/encode');
    const out = await webp(new ImageData(img.data as Uint8ClampedArray<ArrayBuffer>, img.width, img.height), { quality: q });
    return new Blob([out], { type: 'image/webp' });
  }
  if (fmt === 'gif') return encodeGif(img);
  throw new UserError(fmt.toUpperCase() + ' needs Forkframe on your computer. Choose PNG, JPEG, WebP or GIF.');
}

async function run(job: ImageJob): Promise<Blob | [number, number]> {
  if (job.kind === 'dims') return size(job.data, job.name);
  if (job.steps.some((s) => s.type === 'watermark')) await fontReady;
  const img = applySteps(await decode(job.data, job.name), job.steps, watermark);
  return encode(img, job.fmt, job.q);
}

scope.onmessage = async (e: MessageEvent<{ id: number; job: ImageJob }>) => {
  const { id, job } = e.data;
  try {
    scope.postMessage({ id, ok: true, value: await run(job) } satisfies Reply);
  } catch (err) {
    const user = err instanceof UserError;
    scope.postMessage({ id, ok: false, error: user ? (err as Error).message : String((err as Error)?.message ?? err), user } satisfies Reply);
  }
};
