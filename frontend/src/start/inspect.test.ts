import { deflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { details, metadataLine } from './details';
import { docxText, imageMetadata, inspect, jsonGrid, parseDelimited, pdfFacts, readTiff, sheetRows } from './inspect';
import { duration, formatOf } from './format';
import { readZipDirectory, readZipText } from './zipread';
import { zip } from '../shared/zip';

const enc = new TextEncoder();
const file = (name: string, data: BlobPart, type = '') => new File([data], name, { type });

/** Little-endian TIFF with Make, Model and a GPS IFD holding latitude and longitude. */
function tiff({ gps = true, make = 'Canon', model = 'Canon EOS R5' } = {}): Uint8Array {
  const out: number[] = [];
  const put = (v: number, n: number) => { for (let i = 0; i < n; i++) out.push((v >>> (8 * i)) & 255); };
  const str = (s: string) => [...enc.encode(s + '\0')];
  const makeBytes = str(make), modelBytes = str(model);
  const entries = gps ? 3 : 2;
  const ifd0 = 8, ifdLen = 2 + entries * 12 + 4;
  const makeAt = ifd0 + ifdLen, modelAt = makeAt + makeBytes.length, gpsAt = modelAt + modelBytes.length;
  out.push(0x49, 0x49, 42, 0); put(ifd0, 4);
  put(entries, 2);
  put(0x010f, 2); put(2, 2); put(makeBytes.length, 4); put(makeAt, 4);
  put(0x0110, 2); put(2, 2); put(modelBytes.length, 4); put(modelAt, 4);
  if (gps) { put(0x8825, 2); put(4, 2); put(1, 4); put(gpsAt, 4); }
  put(0, 4);
  out.push(...makeBytes, ...modelBytes);
  if (gps) { put(2, 2); put(0x0002, 2); put(5, 2); put(3, 4); put(0, 4); put(0x0004, 2); put(5, 2); put(3, 4); put(0, 4); put(0, 4); }
  return Uint8Array.from(out);
}

const jpeg = (...segments: [number, Uint8Array][]) => {
  const out: number[] = [0xff, 0xd8];
  for (const [marker, body] of segments) out.push(0xff, marker, (body.length + 2) >> 8, (body.length + 2) & 255, ...body);
  out.push(0xff, 0xda, 0, 2, 1, 2, 3, 0xff, 0xd9);
  return Uint8Array.from(out);
};
const exif = (t: Uint8Array) => Uint8Array.from([...enc.encode('Exif\0\0'), ...t]);

describe('image metadata', () => {
  it('finds GPS and camera in a JPEG', () => {
    const m = imageMetadata(jpeg([0xe1, exif(tiff())]));
    expect(m).toMatchObject({ state: 'found', gps: true, camera: 'Canon EOS R5', kinds: ['EXIF'] });
    expect(metadataLine(m)).toBe('GPS location · Camera Canon EOS R5 · EXIF');
  });

  it('tells a camera without GPS apart', () => {
    const m = imageMetadata(jpeg([0xe1, exif(tiff({ gps: false, make: 'Nikon', model: 'Z6 II' }))]));
    expect(m).toMatchObject({ state: 'found', gps: false, camera: 'Nikon Z6 II' });
  });

  it('reports none for a clean JPEG and unknown when cut short', () => {
    const clean = jpeg([0xe0, enc.encode('JFIF\0')]);
    expect(imageMetadata(clean).state).toBe('none');
    expect(imageMetadata(clean, true).state).toBe('unknown');
    expect(imageMetadata(clean.subarray(0, 12)).state).toBe('unknown');
    expect(imageMetadata(enc.encode('GIF89a....')).state).toBe('unknown');
  });

  it('sees XMP and IPTC segments', () => {
    expect(imageMetadata(jpeg([0xe1, enc.encode('http://ns.adobe.com/xap/1.0/\0<x/>')])).kinds).toEqual(['XMP']);
    expect(imageMetadata(jpeg([0xed, enc.encode('Photoshop 3.0\0')])).kinds).toEqual(['IPTC']);
  });

  it('reads PNG chunks', () => {
    const chunk = (type: string, data: number[]) => [0, 0, 0, data.length, ...enc.encode(type), ...data, 0, 0, 0, 0];
    const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
    const clean = Uint8Array.from([...sig, ...chunk('IHDR', new Array(13).fill(0)), ...chunk('IDAT', [1, 2]), ...chunk('IEND', [])]);
    expect(imageMetadata(clean).state).toBe('none');
    const withExif = Uint8Array.from([...sig, ...chunk('IHDR', new Array(13).fill(0)), ...chunk('eXIf', [...tiff()]), ...chunk('IEND', [])]);
    expect(imageMetadata(withExif)).toMatchObject({ state: 'found', gps: true });
    const text = Uint8Array.from([...sig, ...chunk('tEXt', [...enc.encode('Author\0Me')]), ...chunk('IEND', [])]);
    expect(imageMetadata(text).kinds).toEqual(['Text']);
  });

  it('survives a broken TIFF', () => {
    expect(readTiff(Uint8Array.from([1, 2, 3]), 0)).toBeNull();
  });

  it('reads from a File through inspect', async () => {
    const f = file('trip.JPG', jpeg([0xe1, exif(tiff())]), 'image/jpeg');
    expect((await inspect(f, 'image')).metadata?.gps).toBe(true);
    expect((await inspect(file('a.heic', 'x'), 'image')).metadata?.state).toBe('unknown');
  });
});

describe('PDF', () => {
  it('counts pages and reads the title', () => {
    const body = '%PDF-1.4\n1 0 obj<</Type /Pages /Kids [2 0 R 3 0 R] /Count 2>>endobj\n2 0 obj<</Type /Page>>endobj\n3 0 obj<</Type /Page>>endobj\n4 0 obj<</Title (My \\(doc\\)) /Author (Ann)>>endobj';
    expect(pdfFacts(body)).toMatchObject({ pages: 2, title: 'My (doc)', author: 'Ann', encrypted: false });
    expect(pdfFacts('%PDF-1.4 /Type/Page /Type/Page').pages).toBe(2);
    expect(pdfFacts('%PDF-1.7 compressed').pages).toBeUndefined();
    expect(pdfFacts('/Encrypt 5 0 R').encrypted).toBe(true);
  });
});

describe('tables', () => {
  it('parses quoted CSV', () => {
    expect(parseDelimited('a,b\n"x, y","say ""hi"""\r\n1,2', ',')).toEqual([['a', 'b'], ['x, y', 'say "hi"'], ['1', '2']]);
    expect(parseDelimited('﻿a;b\n1;2\n', ';')).toEqual([['a', 'b'], ['1', '2']]);
    expect(parseDelimited('a\nb\nc\n', ',', 2)).toEqual([['a'], ['b']]);
  });

  it('previews CSV, TSV and counts', async () => {
    const f = await inspect(file('people.csv', 'name,age\nAnna,30\nBen,41\n'), 'table', true);
    expect(f.grid).toMatchObject({ total: 3, columns: 2, more: false, header: true });
    const t = await inspect(file('x.tsv', 'a\tb\tc\n1\t2\t3\n'), 'table', true);
    expect(t.grid?.columns).toBe(3);
    const semi = await inspect(file('x.csv', 'a;b\n1;2\n'), 'table', true);
    expect(semi.grid?.columns).toBe(2);
  });

  it('turns JSON into rows', async () => {
    expect(jsonGrid([{ a: 1, b: 'x' }, { a: 2, c: { z: 1 } }])).toMatchObject({ columns: 3, total: 3, rows: [['a', 'b', 'c'], ['1', 'x', ''], ['2', '', '{"z":1}']] });
    expect(jsonGrid({ items: [[1, 2], [3, 4]] })).toMatchObject({ header: false, total: 2 });
    expect(jsonGrid({ a: 1 })).toBeNull();
    const f = await inspect(file('d.json', '{"a": 1}'), 'table', true);
    expect(f.text?.head).toContain('"a"');
    expect((await inspect(file('bad.json', '{'), 'table', true)).note).toMatch(/not valid/);
  });

  it('reads cells of a worksheet', () => {
    const xml = '<worksheet><dimension ref="A1:C3"/><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="inlineStr"><is><t>z &amp; y</t></is></c></row>'
      + '<row r="2"><c r="B2"><v>5</v></c><c r="C2" t="b"><v>1</v></c></row></sheetData></worksheet>';
    expect(sheetRows(xml, ['name'])).toEqual({ rows: [['name', '', 'z & y'], ['', '5', 'TRUE']], total: 3 });
  });

  it('opens a stored XLSX', async () => {
    const parts: [string, Uint8Array][] = [
      ['xl/workbook.xml', enc.encode('<workbook><sheets><sheet name="Data" sheetId="1" r:id="rId7"/></sheets></workbook>')],
      ['xl/_rels/workbook.xml.rels', enc.encode('<Relationships><Relationship Id="rId7" Target="worksheets/s9.xml"/></Relationships>')],
      ['xl/sharedStrings.xml', enc.encode('<sst><si><t>name</t></si><si><r><t>an</t></r><r><t>na</t></r></si></sst>')],
      ['xl/worksheets/s9.xml', enc.encode('<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c></row><row r="2"><c r="A2" t="s"><v>1</v></c></row></sheetData></worksheet>')],
    ];
    const f = await inspect(file('book.xlsx', zip(parts)), 'table', true);
    expect(f.grid).toMatchObject({ sheet: 'Data', total: 2, columns: 1, rows: [['name'], ['anna']] });
    expect(details({ name: 'book.xlsx', size: 10 }, 'table', f).map(([k, v]) => k + '=' + v)).toEqual(expect.arrayContaining(['Rows=1', 'Columns=1', 'Sheet=Data']));
  });
});

describe('ZIP', () => {
  const entries: [string, Uint8Array][] = [['docs/a.txt', enc.encode('hello')], ['b.bin', new Uint8Array(100)]];

  it('lists the central directory without unpacking', async () => {
    const f = file('x.zip', zip(entries));
    const list = await readZipDirectory(f);
    expect(list.map((e) => [e.name, e.size, e.directory])).toEqual([['docs/a.txt', 5, false], ['b.bin', 100, false]]);
    const facts = await inspect(f, 'zip', true);
    expect(facts.zip).toMatchObject({ total: 2, size: 105 });
    expect(await readZipText(f, list, 'docs/a.txt')).toBe('hello');
  });

  it('reads deflated entries and UTF-8 names', async () => {
    const text = 'compress me '.repeat(50);
    const name = enc.encode('дом.txt');
    const packed = deflateRawSync(Buffer.from(text));
    const local = new Uint8Array(30 + name.length + packed.length), v = new DataView(local.buffer);
    v.setUint32(0, 0x04034b50, true); v.setUint16(6, 2048, true); v.setUint16(8, 8, true); v.setUint32(18, packed.length, true); v.setUint32(22, text.length, true); v.setUint16(26, name.length, true);
    local.set(name, 30); local.set(packed, 30 + name.length);
    const cd = new Uint8Array(46 + name.length), c = new DataView(cd.buffer);
    c.setUint32(0, 0x02014b50, true); c.setUint16(8, 2048, true); c.setUint16(10, 8, true); c.setUint32(20, packed.length, true); c.setUint32(24, text.length, true); c.setUint16(28, name.length, true); c.setUint32(42, 0, true);
    cd.set(name, 46);
    const end = new Uint8Array(22), e = new DataView(end.buffer);
    e.setUint32(0, 0x06054b50, true); e.setUint16(8, 1, true); e.setUint16(10, 1, true); e.setUint32(12, cd.length, true); e.setUint32(16, local.length, true);
    const f = file('d.zip', new Blob([local, cd, end]));
    const list = await readZipDirectory(f);
    expect(list[0]).toMatchObject({ name: 'дом.txt', method: 8, size: text.length });
    expect(await readZipText(f, list, 'дом.txt')).toBe(text);
  });

  it('rejects other files', async () => {
    await expect(readZipDirectory(file('x.zip', 'not a zip at all, but long enough to scan'))).rejects.toThrow('Not a ZIP');
    expect((await inspect(file('x.zip', 'nope'), 'zip', true)).note).toMatch(/Could not read/);
  });
});

describe('text', () => {
  it('reads Word paragraphs', async () => {
    const xml = '<w:document><w:body><w:p><w:r><w:t>Hello</w:t></w:r><w:r><w:t xml:space="preserve"> world</w:t></w:r></w:p><w:p/><w:p><w:r><w:t>Tom &amp; Jerry</w:t><w:tab/><w:t>x</w:t></w:r></w:p></w:body></w:document>';
    expect(docxText(xml)).toBe('Hello world\n\nTom & Jerry\tx');
    const f = await inspect(file('letter.docx', zip([['word/document.xml', enc.encode(xml)]])), 'doc', true);
    expect(f.text).toMatchObject({ lines: 3, words: 6, more: false });
  });

  it('counts lines and words of plain files', async () => {
    const f = await inspect(file('notes.md', '# Title\n\nSome words here\n'), 'doc', true);
    expect(f.text).toMatchObject({ lines: 3, words: 5 });
    expect((await inspect(file('blob.bin', 'x'), 'file', true))).toEqual({ format: 'BIN' });
  });
});

describe('details', () => {
  it('lists only what is known', () => {
    const rows = details({ name: 'photo.jpg', size: 2_500_000 }, 'image', { format: 'JPG', metadata: { state: 'none', gps: false, kinds: [] } }, { width: 4000, height: 3000 });
    expect(rows).toEqual([['Type', 'Image · JPEG'], ['Size', '2.5 MB'], ['Dimensions', '4,000 × 3,000 px'], ['Metadata', 'None found']]);
    expect(details({ name: 'a.pdf', size: 10 }, 'pdf', { format: 'PDF' }).map((r) => r[0])).toContain('Pages');
  });

  it('formats names and durations', () => {
    expect(formatOf('A.JPG')).toBe('jpeg');
    expect(formatOf('noext')).toBe('');
    expect(duration(75)).toBe('1:15');
    expect(duration(3725)).toBe('1:02:05');
  });
});

describe('PDF text strings', () => {
  it('reads UTF-16, octal escapes and hex strings', async () => {
    const { pdfFacts } = await import('./inspect');
    const utf16 = '\xfe\xff' + [...'Report €'].map((c) => String.fromCharCode(c.charCodeAt(0) >> 8, c.charCodeAt(0) & 255)).join('');
    const esc = utf16.replace(/[()\\]/g, '\\$&').replace(/\r/g, '\\r').replace(/\n/g, '\\n');
    expect(pdfFacts('<</Title (' + esc + ') /Author (Ann \\050B\\051)>>').title).toBe('Report €');
    expect(pdfFacts('<</Title (' + esc + ') /Author (Ann \\050B\\051)>>').author).toBe('Ann (B)');
    expect(pdfFacts('<</Title <FEFF0048 0069>>>').title).toBe('Hi');
  });
});
