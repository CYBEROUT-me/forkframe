/**
 * What a dropped file contains, read in the browser: image metadata, PDF pages, table cells,
 * ZIP entries, document text. Small parsers on purpose; nothing is sent anywhere.
 */
import type { Media } from '../graph/types';
import { formatLabel, formatOf } from './format';
import { readZipDirectory, readZipText, type ZipEntry } from './zipread';

export interface Metadata {
  /** found: something is in the file; none: the whole file was read and there is nothing; unknown: cannot tell. */
  state: 'found' | 'none' | 'unknown';
  gps: boolean;
  camera?: string;
  taken?: string;
  /** Which kinds were found: EXIF, XMP, IPTC, text. */
  kinds: string[];
}

export interface Grid { rows: string[][]; total: number; columns: number; more: boolean; sheet?: string; header: boolean }
export interface TextFacts { head: string; lines: number; words: number; more: boolean }

export interface Facts {
  format: string;
  metadata?: Metadata;
  pages?: number;
  encrypted?: boolean;
  title?: string;
  author?: string;
  grid?: Grid;
  zip?: { entries: ZipEntry[]; total: number; size: number };
  text?: TextFacts;
  /** Why no deeper look was possible. */
  note?: string;
}

const MB = 1024 ** 2;
const GRID_ROWS = 200, GRID_COLS = 60;

// ---------- Tables ----------

/** Parse delimited text with quotes; stops after `limit` rows when given. */
export function parseDelimited(text: string, delimiter: string, limit = Infinity): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], cell = '', quoted = false, i = 0;
  const endRow = () => { row.push(cell); cell = ''; rows.push(row); row = []; };
  if (text.charCodeAt(0) === 0xfeff) i = 1;
  for (; i < text.length && rows.length < limit; i++) {
    const c = text[i];
    if (quoted) {
      if (c !== '"') cell += c;
      else if (text[i + 1] === '"') { cell += '"'; i++; } else quoted = false;
    } else if (c === '"' && !cell) quoted = true;
    else if (c === delimiter) { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; endRow(); }
    else cell += c;
  }
  if ((cell || row.length) && rows.length < limit) endRow();
  return rows;
}

export function guessDelimiter(text: string, name: string): string {
  if (/\.tsv$/i.test(name)) return '\t';
  const line = text.split('\n', 1)[0];
  const counts = [',', ';', '\t', '|'].map((d) => [d, line.split(d).length] as const);
  return counts.reduce((best, c) => (c[1] > best[1] ? c : best))[0];
}

function gridOf(rows: string[][], total: number, more: boolean, extra: Partial<Grid> = {}): Grid {
  const columns = rows.reduce((n, r) => Math.max(n, r.length), 0);
  return { rows: rows.slice(0, GRID_ROWS).map((r) => r.slice(0, GRID_COLS)), total, columns, more, header: true, ...extra };
}

async function delimitedGrid(file: File): Promise<Grid> {
  const whole = file.size <= 16 * MB;
  const text = await file.slice(0, whole ? file.size : 2 * MB).text();
  const rows = parseDelimited(text, guessDelimiter(text, file.name), whole ? Infinity : GRID_ROWS + 1);
  // A cut-off last line is not a row.
  if (!whole && rows.length > 1) rows.pop();
  return gridOf(rows, rows.length, !whole);
}

/** JSON as rows: an array of objects, an array of arrays, or an object holding such an array. */
export function jsonGrid(value: unknown): Grid | null {
  let list = value;
  if (list && typeof list === 'object' && !Array.isArray(list)) {
    const arrays = Object.values(list).filter((v) => Array.isArray(v) && v.length);
    if (arrays.length !== 1) return null;
    list = arrays[0];
  }
  if (!Array.isArray(list) || !list.length) return null;
  const show = (v: unknown) => (v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v));
  const sample = list.slice(0, GRID_ROWS);
  if (sample.every((r) => Array.isArray(r))) return gridOf(sample.map((r) => r.map(show)), list.length, false, { header: false });
  if (!sample.every((r) => r && typeof r === 'object' && !Array.isArray(r))) return null;
  const keys = [...new Set(sample.flatMap((r) => Object.keys(r)))];
  const body = sample.map((r) => keys.map((k) => show((r as Record<string, unknown>)[k])));
  const g = gridOf([keys, ...body], list.length, false);
  return { ...g, total: list.length + 1 };
}

const decodeXml = (s: string) => s.replace(/&(#x[0-9a-f]+|#\d+|lt|gt|amp|quot|apos);/gi, (_, e: string) => {
  if (e[0] === '#') return String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : +e.slice(1));
  return ({ lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" } as Record<string, string>)[e.toLowerCase()];
});

const columnIndex = (ref: string) => [...ref.replace(/\d+/g, '')].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1;

/** The cells of a worksheet XML, with the shared strings looked up. */
export function sheetRows(xml: string, strings: string[], limit = GRID_ROWS): { rows: string[][]; total: number } {
  const rows: string[][] = [];
  const dimension = /<dimension ref="[A-Z]*(\d+)?(?::[A-Z]*(\d+))?"/.exec(xml);
  let seen = 0;
  for (const m of xml.matchAll(/<row\b[^>]*?(?:\/>|>([\s\S]*?)<\/row>)/g)) {
    seen++;
    if (rows.length >= limit) continue;
    const row: string[] = [];
    for (const c of (m[1] ?? '').matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const ref = /\br="([A-Z]+\d+)"/.exec(c[1])?.[1];
      const kind = /\bt="(\w+)"/.exec(c[1])?.[1];
      const body = c[2] ?? '';
      let value = '';
      if (kind === 'inlineStr') value = [...body.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map((t) => decodeXml(t[1])).join('');
      else {
        const v = /<v>([\s\S]*?)<\/v>/.exec(body)?.[1] ?? '';
        value = kind === 's' ? strings[+v] ?? '' : kind === 'b' ? (v === '1' ? 'TRUE' : 'FALSE') : decodeXml(v);
      }
      const at = ref ? columnIndex(ref) : row.length;
      while (row.length < at) row.push('');
      row[at] = value;
    }
    rows.push(row);
  }
  const declared = dimension ? +(dimension[2] ?? dimension[1] ?? 0) : 0;
  return { rows, total: Math.max(seen, declared) };
}

async function workbookGrid(file: File): Promise<Grid | string> {
  if (file.size > 64 * MB) return 'This workbook is too large to preview here.';
  const entries = await readZipDirectory(file);
  const book = await readZipText(file, entries, 'xl/workbook.xml');
  if (book === null) return 'Could not read this workbook.';
  const sheet = /<sheet\b[^>]*>/.exec(book)?.[0] ?? '';
  const sheetName = decodeXml(/\bname="([^"]*)"/.exec(sheet)?.[1] ?? '');
  const id = /\br:id="([^"]*)"/.exec(sheet)?.[1];
  let path = 'xl/worksheets/sheet1.xml';
  const rels = await readZipText(file, entries, 'xl/_rels/workbook.xml.rels');
  for (const r of rels?.matchAll(/<Relationship\b[^>]*>/g) ?? []) {
    if (id && new RegExp(`\\bId="${id}"`).test(r[0])) {
      const target = /\bTarget="([^"]*)"/.exec(r[0])?.[1];
      if (target) path = target.startsWith('/') ? target.slice(1) : 'xl/' + target;
    }
  }
  const xml = await readZipText(file, entries, path);
  if (xml === null) return 'Could not read the first sheet.';
  const shared = await readZipText(file, entries, 'xl/sharedStrings.xml');
  const strings = [...(shared ?? '').matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)]
    .map((si) => [...si[1].matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map((t) => decodeXml(t[1])).join(''));
  const { rows, total } = sheetRows(xml, strings);
  return gridOf(rows, total, false, { sheet: sheetName, header: true });
}

// ---------- Text ----------

function textFacts(text: string, whole: boolean): TextFacts {
  const lines = text.split(/\r?\n/);
  if (lines[lines.length - 1] === '') lines.pop();
  return { head: lines.slice(0, 60).join('\n').slice(0, 8000), lines: lines.length, words: (text.match(/\S+/g) ?? []).length, more: !whole };
}

/** Paragraphs of a Word document's main part. */
export function docxText(xml: string): string {
  return [...xml.matchAll(/<w:p\b[^>]*?(?:\/>|>([\s\S]*?)<\/w:p>)/g)].map((p) => {
    const body = (p[1] ?? '').replace(/<w:tab\b[^>]*\/>/g, '<w:t>\t</w:t>').replace(/<w:(?:br|cr)\b[^>]*\/>/g, '<w:t>\n</w:t>');
    return [...body.matchAll(/<w:t\b[^>]*>([\s\S]*?)<\/w:t>/g)].map((t) => decodeXml(t[1])).join('');
  }).join('\n');
}

// ---------- Image metadata ----------

const ascii = (b: Uint8Array, from: number, to: number) => String.fromCharCode(...b.subarray(from, to));
const startsWith = (b: Uint8Array, at: number, s: string) => ascii(b, at, at + s.length) === s;

interface Tiff { gps: boolean; camera?: string; taken?: string }

/** The camera, date and whether a GPS position is in an EXIF block (a TIFF structure). */
export function readTiff(b: Uint8Array, start: number): Tiff | null {
  try {
    const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const le = ascii(b, start, start + 2) === 'II';
    if (!le && ascii(b, start, start + 2) !== 'MM') return null;
    const u16 = (o: number) => v.getUint16(start + o, le), u32 = (o: number) => v.getUint32(start + o, le);
    const entries = (ifd: number) => Array.from({ length: Math.min(u16(ifd), 200) }, (_, i) => ifd + 2 + i * 12);
    const text = (e: number) => {
      const n = u32(e + 4), at = n > 4 ? u32(e + 8) : e + 8;
      return ascii(b, start + at, start + at + Math.min(n, 100)).replace(/\0.*$/s, '').trim();
    };
    const out: Tiff = { gps: false };
    let make = '', model = '', exif = 0, gps = 0;
    for (const e of entries(u32(4))) {
      const tag = u16(e);
      if (tag === 0x010f) make = text(e);
      else if (tag === 0x0110) model = text(e);
      else if (tag === 0x8769) exif = u32(e + 8);
      else if (tag === 0x8825) gps = u32(e + 8);
    }
    if (model) out.camera = model.toLowerCase().startsWith(make.toLowerCase()) ? model : (make + ' ' + model).trim();
    else if (make) out.camera = make;
    if (exif) for (const e of entries(exif)) if (u16(e) === 0x9003) out.taken = text(e).replace(/^(\d{4}):(\d\d):(\d\d)/, '$1-$2-$3');
    if (gps) out.gps = entries(gps).some((e) => u16(e) === 0x0002 || u16(e) === 0x0004);
    return out;
  } catch {
    return null;
  }
}

function collect(kinds: Set<string>, tiff: Tiff | null, acc: { gps: boolean; camera?: string; taken?: string }) {
  kinds.add('EXIF');
  if (!tiff) return;
  acc.gps ||= tiff.gps;
  acc.camera ??= tiff.camera;
  acc.taken ??= tiff.taken;
}

/** Walk the structure of JPEG, PNG or WebP bytes. `truncated`: the bytes are only the start of the file. */
export function imageMetadata(b: Uint8Array, truncated = false): Metadata {
  const kinds = new Set<string>();
  const acc: { gps: boolean; camera?: string; taken?: string } = { gps: false };
  let complete = false, known = true;
  if (b[0] === 0xff && b[1] === 0xd8) {
    for (let i = 2; i + 4 <= b.length;) {
      if (b[i] !== 0xff) { i++; continue; }
      const m = b[i + 1];
      if (m === 0xff) { i++; continue; }
      if (m === 0x01 || (m >= 0xd0 && m <= 0xd8)) { i += 2; continue; }
      if (m === 0xda || m === 0xd9) { complete = true; break; }
      const len = (b[i + 2] << 8) | b[i + 3], at = i + 4;
      if (m === 0xe1 && startsWith(b, at, 'Exif\0\0')) collect(kinds, readTiff(b, at + 6), acc);
      else if (m === 0xe1 && startsWith(b, at, 'http://ns.adobe.com/xap')) kinds.add('XMP');
      else if (m === 0xed && startsWith(b, at, 'Photoshop 3.0')) kinds.add('IPTC');
      else if (m === 0xfe) kinds.add('Comment');
      i += 2 + len;
    }
  } else if (startsWith(b, 0, '\x89PNG\r\n\x1a\n')) {
    const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
    for (let i = 8; i + 8 <= b.length;) {
      const len = v.getUint32(i), type = ascii(b, i + 4, i + 8), at = i + 8;
      if (type === 'eXIf') collect(kinds, readTiff(b, at), acc);
      else if (type === 'iTXt' && startsWith(b, at, 'XML:com.adobe.xmp')) kinds.add('XMP');
      else if (type === 'tEXt' || type === 'zTXt' || type === 'iTXt') kinds.add('Text');
      else if (type === 'IEND') { complete = true; break; }
      i += 12 + len;
    }
  } else if (startsWith(b, 0, 'RIFF') && startsWith(b, 8, 'WEBP')) {
    const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
    let i = 12;
    for (; i + 8 <= b.length;) {
      const type = ascii(b, i, i + 4), len = v.getUint32(i + 4, true), at = i + 8;
      if (type === 'EXIF') collect(kinds, readTiff(b, startsWith(b, at, 'Exif') ? at + 6 : at), acc);
      else if (type === 'XMP ') kinds.add('XMP');
      i += 8 + len + (len & 1);
    }
    complete = i >= b.length;
  } else known = false;
  const found = [...kinds];
  if (found.length) return { state: 'found', kinds: found, ...acc };
  return { state: known && complete && !truncated ? 'none' : 'unknown', kinds: [], gps: false };
}

// ---------- PDF ----------

/** Bytes as one character each (TextDecoder's "latin1" is windows-1252 and changes 0x80 to 0x9F). */
function binary(b: Uint8Array): string {
  let out = '';
  for (let i = 0; i < b.length; i += 0x8000) out += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return out;
}
const escapes: Record<string, string> = { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f' };
/** The bytes of a (literal string), as one character per byte. */
export function pdfLiteral(t: string): string {
  return t.replace(/\\([0-7]{1,3}|\r\n|[\s\S])/g, (_, c: string) =>
    /^[0-7]/.test(c) ? String.fromCharCode(parseInt(c, 8) & 255) : c === '\r\n' || c === '\n' || c === '\r' ? '' : escapes[c] ?? c);
}
/** The bytes of a <hex string>, as one character per byte. */
export function pdfHex(t: string): string {
  const h = t.replace(/\s/g, '');
  let out = '';
  for (let i = 0; i < h.length; i += 2) out += String.fromCharCode(parseInt((h[i] + (h[i + 1] ?? '0')), 16));
  return out;
}
/** Text strings are UTF-16 with a byte-order mark, UTF-8 with one, or PDFDocEncoding (Latin-1 here). */
export function pdfText(bytes: string): string {
  const b = Uint8Array.from(bytes, (c) => c.charCodeAt(0) & 255);
  if (b[0] === 0xfe && b[1] === 0xff) return new TextDecoder('utf-16be').decode(b.subarray(2));
  if (b[0] === 0xff && b[1] === 0xfe) return new TextDecoder('utf-16le').decode(b.subarray(2));
  if (b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) return new TextDecoder().decode(b.subarray(3));
  return bytes;
}

export function pdfFacts(s: string): Pick<Facts, 'pages' | 'encrypted' | 'title' | 'author'> {
  const counts = [...s.matchAll(/\/Type\s*\/Pages\b[^>]*?\/Count\s+(\d+)|\/Count\s+(\d+)[^>]*?\/Type\s*\/Pages\b/g)].map((m) => +(m[1] ?? m[2]));
  const direct = [...s.matchAll(/\/Type\s*\/Page\b/g)].length;
  const pages = counts.length ? Math.max(...counts) : direct || undefined;
  const text = (key: string) => {
    const lit = new RegExp(`/${key}\\s*\\(((?:\\\\[\\s\\S]|[^)\\\\])*)\\)`).exec(s)?.[1];
    const hex = lit === undefined ? new RegExp(`/${key}\\s*<([0-9A-Fa-f\\s]*)>`).exec(s)?.[1] : undefined;
    const raw = lit !== undefined ? pdfLiteral(lit) : hex !== undefined ? pdfHex(hex) : undefined;
    return raw === undefined ? undefined : pdfText(raw).trim() || undefined;
  };
  return { pages, encrypted: /\/Encrypt\b/.test(s), title: text('Title'), author: text('Author') };
}

// ---------- One file ----------

async function bytesOf(file: Blob, limit: number) {
  return new Uint8Array(await file.slice(0, limit).arrayBuffer());
}

/**
 * Read a file. Without `deep`, only the facts that decide which actions make sense (image
 * metadata, PDF pages); with it, also the cells, entries and text shown in the preview.
 */
export async function inspect(file: File, media: Media, deep = false): Promise<Facts> {
  const facts: Facts = { format: formatLabel(file.name) };
  const fmt = formatOf(file.name);
  try {
    if (media === 'image' && ['jpeg', 'png', 'webp'].includes(fmt)) {
      const cap = file.size <= 16 * MB ? file.size : 2 * MB;
      facts.metadata = imageMetadata(await bytesOf(file, cap), cap < file.size);
    } else if (media === 'image') {
      facts.metadata = { state: 'unknown', kinds: [], gps: false };
    } else if (media === 'pdf') {
      if (file.size <= 64 * MB) Object.assign(facts, pdfFacts(binary(await bytesOf(file, file.size))));
    } else if (!deep) {
      return facts;
    } else if (media === 'table') {
      if (fmt === 'xlsx') {
        const grid = await workbookGrid(file);
        if (typeof grid === 'string') facts.note = grid; else facts.grid = grid;
      } else if (fmt === 'json') {
        if (file.size > 16 * MB) facts.note = 'This JSON file is too large to preview here.';
        else {
          const raw = await file.text();
          const grid = jsonGrid(JSON.parse(raw));
          if (grid) facts.grid = grid; else facts.text = textFacts(raw, true);
        }
      } else facts.grid = await delimitedGrid(file);
    } else if (media === 'zip') {
      const entries = await readZipDirectory(file);
      const files = entries.filter((e) => !e.directory);
      facts.zip = { entries, total: files.length, size: files.reduce((n, e) => n + e.size, 0) };
    } else if (fmt === 'docx') {
      const entries = await readZipDirectory(file);
      const xml = await readZipText(file, entries, 'word/document.xml');
      if (xml === null) facts.note = 'Could not read the text of this document.';
      else facts.text = textFacts(docxText(xml), true);
    } else if (['txt', 'md'].includes(fmt)) {
      const whole = file.size <= 4 * MB;
      facts.text = textFacts(await file.slice(0, whole ? file.size : 256 * 1024).text(), whole);
    }
  } catch (e) {
    facts.note = e instanceof SyntaxError ? 'This file is not valid ' + facts.format + '.' : 'Could not read inside this file.';
  }
  return facts;
}
