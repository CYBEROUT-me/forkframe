"""Metadata removal, PDF pages as images, table conversion and text extraction."""
import csv
import io
import json
import re
import struct
import zipfile
import zlib
from pathlib import PurePosixPath
from xml.etree import ElementTree

from PIL import Image, ImageOps

from . import register_heif

register_heif()

PIXELS = 24_000_000
PAGES = 500
ROWS = 200_000
CELLS = 5_000_000
TEXT = 50 * 1024**2


# ---------- Remove metadata ----------

def _orientation(exif_bytes):
    """EXIF orientation (1-8) from raw TIFF data, 1 when absent."""
    try:
        exif = Image.Exif()
        exif.load(exif_bytes)
        return exif.get(0x0112, 1) if exif.get(0x0112, 1) in range(1, 9) else 1
    except Exception:  # damaged EXIF is dropped like any other metadata
        return 1


def _orientation_only(value):
    """Minimal TIFF data that keeps only the orientation, so photos stay upright."""
    exif = Image.Exif()
    exif[0x0112] = value
    data = exif.tobytes()
    return data[6:] if data.startswith(b'Exif\x00\x00') else data


def _jpeg(data):
    """Drop APP1 (EXIF, XMP), APP12, APP13 (IPTC) and comments without re-encoding."""
    if data[:2] != b'\xff\xd8':
        raise ValueError('Damaged JPEG.')
    out, i, orientation = [b'\xff\xd8'], 2, 1
    while i + 4 <= len(data):
        if data[i] != 0xFF:
            raise ValueError('Damaged JPEG.')
        marker = data[i + 1]
        if marker == 0xDA:  # start of scan: the rest is image data
            break
        size = struct.unpack('>H', data[i + 2:i + 4])[0]
        segment = data[i:i + 2 + size]
        if marker == 0xE1 and segment[4:10] == b'Exif\x00\x00':
            orientation = _orientation(segment[10:])
        elif marker not in (0xE1, 0xEC, 0xED, 0xFE):
            out.append(segment)
        i += 2 + size
    if orientation != 1:
        payload = b'Exif\x00\x00' + _orientation_only(orientation)
        out.insert(1, b'\xff\xe1' + struct.pack('>H', len(payload) + 2) + payload)
    out.append(data[i:])
    return b''.join(out)


def _png(data):
    """Drop text, time and EXIF chunks; keep pixels, color profile and transparency."""
    if data[:8] != b'\x89PNG\r\n\x1a\n':
        raise ValueError('Damaged PNG.')
    out, i, orientation = [data[:8]], 8, 1
    while i + 8 <= len(data):
        size, kind = struct.unpack('>I4s', data[i:i + 8])
        chunk = data[i:i + 12 + size]
        if kind == b'eXIf':
            orientation = _orientation(chunk[8:8 + size])
        elif kind == b'IDAT' and orientation != 1:
            # Keep only the orientation, before the image data as the format asks.
            body = b'eXIf' + _orientation_only(orientation)
            out.append(struct.pack('>I', len(body) - 4) + body + struct.pack('>I', zlib.crc32(body)))
            orientation = 1
        if kind not in (b'tEXt', b'zTXt', b'iTXt', b'tIME', b'eXIf'):
            out.append(chunk)
        i += 12 + size
    return b''.join(out)


def _webp(data):
    """Drop XMP and EXIF chunks (EXIF keeps only the orientation) and fix their flags."""
    if data[:4] != b'RIFF' or data[8:12] != b'WEBP':
        raise ValueError('Damaged WebP.')
    chunks, i, kept = [], 12, False
    while i + 8 <= len(data):
        kind, size = data[i:i + 4], struct.unpack('<I', data[i + 4:i + 8])[0]
        chunk = data[i:i + 8 + size + (size & 1)]
        if kind == b'EXIF':
            raw = chunk[8:8 + size]
            orientation = _orientation(raw[6:] if raw.startswith(b'Exif\x00\x00') else raw)
            if orientation != 1:
                tiff = _orientation_only(orientation)
                chunks.append(b'EXIF' + struct.pack('<I', len(tiff)) + tiff + b'\x00' * (len(tiff) & 1))
                kept = True
        elif kind != b'XMP ':
            chunks.append(chunk)
        i += 8 + size + (size & 1)
    for k, chunk in enumerate(chunks):
        if chunk[:4] == b'VP8X':
            flags = (chunk[8] & ~0x0C) | (0x08 if kept else 0)
            chunks[k] = chunk[:8] + bytes([flags]) + chunk[9:]
    body = b'WEBP' + b''.join(chunks)
    return b'RIFF' + struct.pack('<I', len(body)) + body


def _reencode(data, fmt):
    """Formats without a safe byte-level edit: decode and save without metadata."""
    with Image.open(io.BytesIO(data)) as im:
        if im.width * im.height > PIXELS:
            raise ValueError('Image exceeds 24 MP.')
        frames = getattr(im, 'n_frames', 1)
        if fmt == 'GIF' and frames > 1:
            buf = io.BytesIO()
            im.save(buf, 'GIF', save_all=True, comment=b'')
            return buf.getvalue()
        out = ImageOps.exif_transpose(im)
        out.info.pop('exif', None)
        out.info.pop('xmp', None)
        out.info.pop('comment', None)
        buf = io.BytesIO()
        if fmt in ('AVIF', 'HEIF'):
            out.save(buf, fmt, quality=92)
        elif fmt == 'TIFF':
            out.save(buf, fmt, compression='tiff_lzw')
        else:
            out.save(buf, fmt)
        return buf.getvalue()


def _pdf(data):
    from pypdf import PdfReader, PdfWriter
    reader = PdfReader(io.BytesIO(data))
    if reader.is_encrypted:
        raise ValueError('Unlock encrypted PDFs first.')
    writer = PdfWriter(clone_from=reader)
    writer.metadata = None
    root = writer.root_object
    for key in ('/Metadata', '/PieceInfo'):
        if key in root:
            del root[key]
    for page in writer.pages:
        if '/Metadata' in page:
            del page['/Metadata']
    buf = io.BytesIO()
    writer.write(buf)
    return buf.getvalue()


CORE = ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
        '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" '
        'xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" '
        'xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"/>')


def _office(data):
    """DOCX and XLSX: blank the document properties (author, editor, company, times)."""
    out = io.BytesIO()
    with zipfile.ZipFile(io.BytesIO(data)) as src, zipfile.ZipFile(out, 'w', zipfile.ZIP_DEFLATED) as dest:
        total = sum(e.file_size for e in src.infolist())
        if total > 256 * 1024**2:
            raise ValueError('Document is too large when unpacked.')
        for entry in src.infolist():
            body = src.read(entry)
            if entry.filename == 'docProps/core.xml':
                body = CORE.encode()
            elif entry.filename == 'docProps/app.xml':
                body = re.sub(rb'<(Company|Manager|Template)>[^<]*</\1>', rb'<\1></\1>', body)
            elif entry.filename == 'docProps/custom.xml':
                body = re.sub(rb'<property\b.*?</property>', b'', body, flags=re.S)
            dest.writestr(entry, body)
    return out.getvalue()


def strip_metadata(name, data):
    """The file without camera, GPS, author and editing details. Pixels are not touched where possible."""
    ext = PurePosixPath(name).suffix.lower().lstrip('.')
    if ext in ('jpg', 'jpeg'):
        return _jpeg(data)
    if ext == 'png':
        return _png(data)
    if ext == 'webp':
        return _webp(data)
    if ext in ('gif', 'bmp'):
        return _reencode(data, 'GIF' if ext == 'gif' else 'BMP')
    if ext in ('tif', 'tiff', 'avif', 'heic', 'heif'):
        return _reencode(data, {'tif': 'TIFF', 'tiff': 'TIFF', 'avif': 'AVIF'}.get(ext, 'HEIF'))
    if ext == 'pdf':
        return _pdf(data)
    if ext in ('docx', 'xlsx'):
        return _office(data)
    return data


# ---------- PDF to images ----------

def page_numbers(spec, count):
    """'' for all pages, or '1, 3-5'. Returns 0-based indexes in order."""
    if not spec.strip():
        return list(range(count))
    pages = []
    for part in spec.split(','):
        first, _, last = part.strip().partition('-')
        if not first.strip().isdigit() or not (last or first).strip().isdigit():
            raise ValueError('Write pages as 1, 3-5.')
        a, b = int(first), int(last or first)
        if not 1 <= a <= b:
            raise ValueError('Write pages as 1, 3-5.')
        pages.extend(i - 1 for i in range(a, min(b, count) + 1))
    if not pages:
        raise ValueError('None of these pages exist in the PDF.')
    return pages


def pdf_images(name, data, dpi, pages=''):
    """Each chosen page as a PNG: [(name, bytes)]."""
    import pypdfium2 as pdfium
    try:
        doc = pdfium.PdfDocument(data)
    except pdfium.PdfiumError as exc:
        raise ValueError('Unlock or repair this PDF first.' if 'password' in str(exc).lower() else 'Damaged PDF.')
    try:
        chosen = page_numbers(pages, len(doc))
        if len(chosen) > PAGES:
            raise ValueError('Use up to 500 pages.')
        stem = PurePosixPath(name).stem or 'page'
        out = []
        for index in chosen:
            page = doc[index]
            w, h = page.get_size()
            scale = dpi / 72
            if w * h * scale * scale > PIXELS:
                scale = (PIXELS / (w * h)) ** 0.5
            image = page.render(scale=scale, may_draw_forms=True).to_pil()
            page.close()
            buf = io.BytesIO()
            image.save(buf, 'PNG', optimize=False, compress_level=6)
            out.append((f'{stem}-{index + 1:03}.png', buf.getvalue()))
        return out
    finally:
        doc.close()


# ---------- Tables ----------

def _rows_from_json(data):
    try:
        value = json.loads(data.decode('utf-8-sig'))
    except (UnicodeDecodeError, json.JSONDecodeError):
        raise ValueError('Invalid JSON.')
    if isinstance(value, dict):
        lists = [v for v in value.values() if isinstance(v, list)]
        value = lists[0] if len(lists) == 1 else [value]
    if not isinstance(value, list) or not value:
        raise ValueError('JSON must be a list of rows.')
    if all(isinstance(r, dict) for r in value):
        header = list(dict.fromkeys(k for r in value for k in r))
        return [header] + [[r.get(k) for k in header] for r in value]
    if all(isinstance(r, list) for r in value):
        return value
    raise ValueError('JSON must be a list of objects or a list of lists.')


def _cell(value):
    if isinstance(value, (dict, list)):
        return json.dumps(value, ensure_ascii=False)
    return value


def read_table(name, data):
    """Rows of a CSV, TSV, XLSX (first sheet) or JSON file."""
    ext = PurePosixPath(name).suffix.lower().lstrip('.')
    if ext == 'xlsx':
        from openpyxl import load_workbook
        try:
            book = load_workbook(io.BytesIO(data), read_only=True, data_only=True)
        except Exception:
            raise ValueError('Damaged XLSX.')
        try:
            rows = [list(r) for r in book.worksheets[0].iter_rows(values_only=True)]
        finally:
            book.close()
        while rows and all(v is None for v in rows[-1]):
            rows.pop()
    elif ext == 'json':
        rows = _rows_from_json(data)
    else:
        text = data.decode('utf-8-sig', errors='replace')
        if ext == 'tsv':
            dialect = csv.excel_tab
        else:
            try:
                dialect = csv.Sniffer().sniff(text[:20000], delimiters=',;\t|')
            except csv.Error:
                dialect = csv.excel
        rows = list(csv.reader(io.StringIO(text), dialect))
    if len(rows) > ROWS or sum(len(r) for r in rows) > CELLS:
        raise ValueError('Tables are limited to 200,000 rows and 5 million cells.')
    return rows


def write_table(rows, fmt):
    if fmt == 'xlsx':
        from openpyxl import Workbook
        book = Workbook(write_only=True)
        sheet = book.create_sheet('Sheet1')
        for r in rows:
            sheet.append([_cell(v) for v in r])
        buf = io.BytesIO()
        book.save(buf)
        return buf.getvalue()
    if fmt == 'json':
        header = [str(h) if h not in (None, '') else f'column{i + 1}' for i, h in enumerate(rows[0] if rows else [])]
        records = [{h: (r[i] if i < len(r) else None) for i, h in enumerate(header)} for r in rows[1:]]
        return json.dumps(records, ensure_ascii=False, indent=2, default=str).encode()
    buf = io.StringIO()
    csv.writer(buf, lineterminator='\r\n').writerows([['' if v is None else _cell(v) for v in r] for r in rows])
    return ('﻿' + buf.getvalue()).encode()  # BOM so Excel opens UTF-8 correctly


NUMBER = re.compile(r'-?(0|[1-9]\d{0,14})(\.\d+)?')


def _typed(value):
    """CSV cells are text; numbers like 42 or -3.5 become numbers (007 and 1e5 stay text)."""
    if isinstance(value, str) and NUMBER.fullmatch(value):
        return float(value) if '.' in value else int(value)
    return value


def convert_table(name, data, fmt):
    rows = read_table(name, data)
    if fmt != 'csv' and PurePosixPath(name).suffix.lower() in ('.csv', '.tsv'):
        rows = [[_typed(v) for v in r] for r in rows]
    return PurePosixPath(name).stem + '.' + fmt, write_table(rows, fmt)


# ---------- Text ----------

W = '{http://schemas.openxmlformats.org/wordprocessingml/2006/main}'


def _docx_text(data):
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        info = z.getinfo('word/document.xml')
        if info.file_size > TEXT * 4:
            raise ValueError('Document is too large.')
        root = ElementTree.fromstring(z.read(info))
    lines = []
    for para in root.iter(W + 'p'):
        parts = []
        for node in para.iter():
            if node.tag == W + 't' and node.text:
                parts.append(node.text)
            elif node.tag == W + 'tab':
                parts.append('\t')
            elif node.tag in (W + 'br', W + 'cr'):
                parts.append('\n')
        lines.append(''.join(parts))
    return '\n'.join(lines)


def extract_text(name, data):
    """Plain UTF-8 text of a PDF, DOCX, TXT or Markdown file."""
    ext = PurePosixPath(name).suffix.lower().lstrip('.')
    if ext == 'pdf':
        from pypdf import PdfReader
        reader = PdfReader(io.BytesIO(data))
        if reader.is_encrypted:
            raise ValueError('Unlock encrypted PDFs first.')
        if len(reader.pages) > PAGES:
            raise ValueError('Use up to 500 pages.')
        text = '\n\n'.join((page.extract_text() or '').strip() for page in reader.pages)
    elif ext == 'docx':
        try:
            text = _docx_text(data)
        except (KeyError, zipfile.BadZipFile, ElementTree.ParseError):
            raise ValueError('Damaged DOCX.')
    else:
        text = data.decode('utf-8-sig', errors='replace')
    return PurePosixPath(name).stem + '.txt', text.encode()
