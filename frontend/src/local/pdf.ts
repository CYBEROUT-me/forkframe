/**
 * PDF steps in the browser, by the server's rules (forkframe/ops/files.py pdf_step, page_list,
 * pdf_pages and ops/docs.py pdf_images, page_numbers, _pdf): pdf-lib edits files, pdf.js draws pages.
 * Loaded only when a workflow or a preview needs it.
 */
import { PDFArray, PDFDocument, PDFName, PDFRawStream, PDFRef, degrees } from 'pdf-lib';
import pdfWorker from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { stemOf } from './names';
import type { Pixels } from './pixels';

/** A message for the person running the workflow. */
export class PdfError extends Error {}

const PAGES = 500;
const PIXELS = 24_000_000;
const LIMIT = 128 * 1024 ** 2;

const pad = (n: number) => String(n).padStart(3, '0');

/** "3, 1-2, 5-1" for the PDF pages step: in order, backwards ranges and repeats allowed. 0-based. */
export function pageList(spec: string, count: number) {
  if (!spec.trim()) return Array.from({ length: count }, (_, i) => i);
  const pages: number[] = [];
  for (const part of spec.split(',')) {
    const [first, last = ''] = part.trim().split(/-(.*)/s);
    const digits = (s: string) => /^\d+$/.test(s.trim());
    if (!digits(first) || !digits(last || first)) throw new PdfError('Write pages as 1, 3-5 or 5-1.');
    const a = +first, b = +(last || first);
    for (const n of [a, b]) {
      if (n < 1 || n > count) throw new PdfError(`This PDF has ${count} page${count !== 1 ? 's' : ''}; page ${n} does not exist.`);
    }
    if (a <= b) for (let i = a - 1; i < b; i++) pages.push(i);
    else for (let i = a - 1; i > b - 2; i--) pages.push(i);
  }
  if (pages.length > PAGES) throw new PdfError('Use 1 to 500 PDF pages.');
  return pages;
}

/** "1, 3-5" for PDF to images: pages past the end are left out. 0-based. */
export function pageNumbers(spec: string, count: number) {
  if (!spec.trim()) return Array.from({ length: count }, (_, i) => i);
  const pages: number[] = [];
  for (const part of spec.split(',')) {
    const [first, last = ''] = part.trim().split(/-(.*)/s);
    const digits = (s: string) => /^\d+$/.test(s.trim());
    if (!digits(first) || !digits(last || first)) throw new PdfError('Write pages as 1, 3-5.');
    const a = +first, b = +(last || first);
    if (a < 1 || a > b) throw new PdfError('Write pages as 1, 3-5.');
    for (let i = a; i <= Math.min(b, count); i++) pages.push(i - 1);
  }
  if (!pages.length) throw new PdfError('None of these pages exist in the PDF.');
  return pages;
}

async function load(data: Blob, locked = 'Unlock encrypted PDFs before importing.') {
  const bytes = new Uint8Array(await data.arrayBuffer());
  let doc: PDFDocument;
  try {
    doc = await PDFDocument.load(bytes, { updateMetadata: false });
  } catch (err) {
    if (/encrypt/i.test((err as Error).name + (err as Error).message)) throw new PdfError(locked);
    throw new PdfError('Damaged PDF.');
  }
  if (doc.isEncrypted) throw new PdfError(locked);
  return doc;
}

/** Content streams saved without compression get Flate, as pypdf's compress_content_streams does. */
function compressContents(doc: PDFDocument) {
  for (const page of doc.getPages()) {
    const contents = page.node.get(PDFName.of('Contents'));
    const refs = contents instanceof PDFArray ? contents.asArray() : [contents];
    for (const ref of refs) {
      if (!(ref instanceof PDFRef)) continue;
      const stream = doc.context.lookup(ref);
      if (stream instanceof PDFRawStream && !stream.dict.has(PDFName.of('Filter'))) {
        doc.context.assign(ref, doc.context.flateStream(stream.contents));
      }
    }
  }
}

const save = async (doc: PDFDocument) => new Blob([await doc.save() as Uint8Array<ArrayBuffer>], { type: 'application/pdf' });
const blank = () => PDFDocument.create({ updateMetadata: false });

function check(output: [string, Blob][]) {
  if (output.length > PAGES || output.reduce((n, [, b]) => n + b.size, 0) > LIMIT) throw new PdfError('Limit: 500 files or 128 MiB expanded.');
}

/** Merge, Split or Shrink. Images to PDF is imageToPdf. */
export async function pdfStep(items: [string, Blob][], kind: 'merge' | 'split' | 'shrink'): Promise<[string, Blob][]> {
  const output: [string, Blob][] = [];
  const merged = await blank();
  let total = 0;
  for (const [name, data] of items) {
    if (!name.toLowerCase().endsWith('.pdf')) throw new PdfError('Filter to PDF files before this step.');
    const doc = await load(data);
    const count = doc.getPageCount();
    total += count;
    if (total > PAGES || !count) throw new PdfError('Use 1 to 500 PDF pages.');
    if (kind === 'merge') {
      for (const page of await merged.copyPages(doc, doc.getPageIndices())) merged.addPage(page);
      continue;
    }
    if (kind === 'shrink') {
      compressContents(doc);
      output.push([name, await save(doc)]);
      check(output);
      continue;
    }
    for (let i = 0; i < count; i++) {
      const one = await blank();
      const [page] = await one.copyPages(doc, [i]);
      one.addPage(page);
      output.push([`${stemOf(name)}-${pad(i + 1)}.pdf`, await save(one)]);
      check(output);
    }
  }
  if (kind === 'merge') {
    output.push(['merged.pdf', await save(merged)]);
    check(output);
  }
  return output;
}

/** Keep, reorder or repeat pages and turn each kept page clockwise. */
export async function pdfPages(name: string, data: Blob, keep = '', rotate = 0): Promise<[string, Blob]> {
  const doc = await load(data);
  const count = doc.getPageCount();
  if (count < 1 || count > PAGES) throw new PdfError('Use 1 to 500 PDF pages.');
  const out = await blank();
  const chosen = pageList(keep, count);
  const copies = await out.copyPages(doc, chosen);
  for (const page of copies) {
    out.addPage(page);
    if (rotate) page.setRotation(degrees((page.getRotation().angle + rotate) % 360));
  }
  return [stemOf(name) + '.pdf', await save(out)];
}

/** One page per image at 144 dpi, as Pillow saves a PDF; jpeg is the image saved as JPEG on white. */
export async function imageToPdf(name: string, jpeg: Blob): Promise<[string, Blob]> {
  const doc = await blank();
  const image = await doc.embedJpg(new Uint8Array(await jpeg.arrayBuffer()));
  const w = image.width * 72 / 144, h = image.height * 72 / 144;
  doc.addPage([w, h]).drawImage(image, { x: 0, y: 0, width: w, height: h });
  return [stemOf(name) + '.pdf', await save(doc)];
}

/** The PDF without its document information, XMP metadata and editing data. */
export async function stripPdf(data: Blob): Promise<Blob> {
  const doc = await load(data, 'Unlock encrypted PDFs first.');
  doc.context.trailerInfo.Info = undefined;
  for (const key of ['Metadata', 'PieceInfo']) doc.catalog.delete(PDFName.of(key));
  for (const page of doc.getPages()) page.node.delete(PDFName.of('Metadata'));
  return save(doc);
}

// ---------- Drawing pages (pdf.js) ----------

export async function openPdf(data: Blob) {
  // pdf.js only loads when pages are drawn; Merge, Split and the rest need only pdf-lib.
  const pdfjs = await import('pdfjs-dist');
  pdfjs.GlobalWorkerOptions.workerSrc = pdfWorker;
  const task = pdfjs.getDocument({
      data: new Uint8Array(await data.arrayBuffer()),
      cMapUrl: '/pdfjs/cmaps/', cMapPacked: true, standardFontDataUrl: '/pdfjs/standard_fonts/',
    wasmUrl: '/pdfjs/wasm/', iccUrl: '/pdfjs/iccs/', useSystemFonts: false,
  });
  try {
    return { doc: await task.promise, close: () => task.destroy() };
  } catch (err) {
    await task.destroy();
    throw new PdfError((err as Error).name === 'PasswordException' ? 'Unlock or repair this PDF first.' : 'Damaged PDF.');
  }
}

type Doc = Awaited<ReturnType<typeof openPdf>>['doc'];

/** Page index (0-based) drawn on white at dpi, at most 24 MP, sized like PDFium's render. */
export async function drawPage(doc: Doc, index: number, dpi: number): Promise<Pixels> {
  const page = await doc.getPage(index + 1);
  const base = page.getViewport({ scale: 1 });
  let scale = dpi / 72;
  if (base.width * base.height * scale * scale > PIXELS) scale = Math.sqrt(PIXELS / (base.width * base.height));
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(base.width * scale);
  canvas.height = Math.ceil(base.height * scale);
  const g = canvas.getContext('2d', { willReadFrequently: true })!;
  await page.render({ canvas, canvasContext: g, viewport, background: 'white' }).promise;
  const img = g.getImageData(0, 0, canvas.width, canvas.height);
  canvas.width = 1;
  page.cleanup();
  return { width: img.width, height: img.height, data: img.data };
}

/** The chosen pages as [name, pixels]: "report-001.png". */
export async function pageImages(name: string, data: Blob, dpi: number, spec: string, each: (name: string, img: Pixels) => Promise<void>) {
  const { doc, close } = await openPdf(data);
  try {
    const chosen = pageNumbers(spec, doc.numPages);
    if (chosen.length > PAGES) throw new PdfError('Use up to 500 pages.');
    const stem = stemOf(name) || 'page';
    for (const index of chosen) await each(`${stem}-${pad(index + 1)}.png`, await drawPage(doc, index, dpi));
  } finally {
    await close();
  }
}
