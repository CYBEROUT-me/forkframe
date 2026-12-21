/** Reading the files people drop or choose. */
import { mediaOf } from '../graph/catalog';
import { SITE } from '../shared/site';
import type { Media } from '../graph/types';
import { request } from '../shared/api';
import { canvas, toBlob } from '../render/canvas';

export const MAX_PIXELS = 24_000_000;

export const isHeic = (f: File) => /^image\/hei[cf]$/.test(f.type) || /\.hei[cf]$/i.test(f.name);
export const isSvg = (f: File) => f.type === 'image/svg+xml' || /\.svg$/i.test(f.name);
/** The type the server will see; SVG is uploaded as PNG. */
export const fileMedia = (f: File): Media => (isSvg(f) ? 'image' : mediaOf(f.name));

export async function decode(f: Blob): Promise<ImageBitmap> {
  const img = await createImageBitmap(f);
  if (img.width * img.height > MAX_PIXELS) {
    img.close();
    throw Error('Image exceeds 24 MP');
  }
  return img;
}

/** Draw an SVG at 2048 px or more on its long side. */
async function rasterize(f: File) {
  const url = URL.createObjectURL(f), img = new Image();
  try {
    img.src = url;
    await img.decode();
  } finally {
    URL.revokeObjectURL(url);
  }
  const w = img.naturalWidth || 1024, h = img.naturalHeight || 1024;
  const k = Math.max(1, 2048 / Math.max(w, h));
  const c = canvas(Math.round(w * k), Math.round(h * k));
  c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height);
  const blob = await toBlob(c, 'image/png');
  c.width = 1;
  return blob!;
}

/** Decode any image for the previews: HEIC through the server (or Safari on the site), SVG in the browser. */
export async function previewImage(f: File): Promise<ImageBitmap> {
  if (isSvg(f)) return decode(await rasterize(f));
  // On the site only browsers that read HEIC themselves (Safari) can show it.
  if (isHeic(f) && SITE) return decode(f).catch(() => { throw Error('this browser cannot open HEIC photos'); });
  if (isHeic(f)) return decode(await (await request('convert', { fmt: 'png', q: 100 }, f)).blob());
  return decode(f);
}

/** The server cannot draw SVG: send it as a PNG of the same name. */
export async function uploadable(f: File): Promise<File> {
  if (!isSvg(f)) return f;
  return new File([await rasterize(f)], f.name.replace(/\.svg$/i, '') + '.png', { type: 'image/png' });
}
