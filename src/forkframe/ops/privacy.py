"""Privacy steps: text recognition (OCR), redaction of personal data and hiding faces.

OCR and redaction of scans use Tesseract. Redacted pages are replaced by images
with black boxes, so the hidden text is gone from the file, not just covered.
"""
import csv
import ctypes
import io
import os
import re
from functools import lru_cache
from pathlib import PurePosixPath

from PIL import Image, ImageDraw, ImageFilter

from . import images, tools

PAGES = 500
PIXELS = 60_000_000
OCR_DPI = 300
REDACT_DPI = 200
LANGS = re.compile(r'[a-z]{3}(_[a-z]+)?(\+[a-z]{3}(_[a-z]+)?){0,3}')
STYLES = ('blur', 'pixel', 'box')
RAW = {'jpg': 'jpeg', 'jpeg': 'jpeg', 'png': 'png', 'webp': 'webp', 'gif': 'gif', 'avif': 'avif'}


# ---------- Tesseract ----------

@lru_cache
def installed(exe):
    out = tools.run([exe, '--list-langs'], 60, 'Text recognition').stdout.decode('utf-8', 'replace')
    return {line.strip() for line in out.splitlines()[1:] if line.strip()}


def tesseract(lang):
    exe = tools.need('tesseract', 'Text recognition')
    missing = [code for code in lang.split('+') if code not in installed(exe)]
    if missing:
        raise ValueError('Tesseract has no language data for ' + ', '.join(missing) + ' on this server.')
    return exe


def recognize(exe, path, lang, dpi, kind, textonly=False):
    """Run Tesseract on one image file. kind is pdf or tsv. Returns what it wrote."""
    base = path.with_name(path.stem + '-ocr')
    args = [exe, str(path), str(base), '-l', lang, '--dpi', str(dpi)]
    if textonly:
        args += ['-c', 'textonly_pdf=1']
    tools.run(args + [kind], 600, 'Text recognition', env={**os.environ, 'OMP_THREAD_LIMIT': '1'})
    out = base.with_name(base.name + '.' + kind)
    data = out.read_bytes()
    out.unlink()
    return data


def output_name(name):
    """Images keep their name when Forkframe can write the format, else become PNG."""
    path = PurePosixPath(name)
    return name if path.suffix.lower().lstrip('.') in RAW else (path.stem or 'image') + '.png'


def encode(name, image):
    return images.encode(image, RAW.get(PurePosixPath(name).suffix.lower().lstrip('.'), 'png'), 92)


# ---------- PDF helpers ----------

def open_pdf(data):
    import pypdfium2 as pdfium
    from pypdf import PdfReader
    if PdfReader(io.BytesIO(data)).is_encrypted:
        raise ValueError('Unlock encrypted PDFs first.')
    try:
        doc = pdfium.PdfDocument(data)
    except pdfium.PdfiumError:
        raise ValueError('Damaged PDF.')
    if len(doc) > PAGES:
        doc.close()
        raise ValueError('Use up to 500 pages.')
    return doc


def page_text(textpage):
    """The characters of a page, one per index, as pdfium numbers them."""
    import pypdfium2.raw as raw
    return ''.join(chr(raw.FPDFText_GetUnicode(textpage.raw, i) or 32) for i in range(textpage.count_chars()))


def has_text(text):
    return len(''.join(text.split())) >= 20


def render(page, dpi):
    """The page as shown, as RGB, and the DPI it was drawn at."""
    w, h = page.get_size()
    scale = dpi / 72
    if w * h * scale * scale > PIXELS:
        scale = (PIXELS / (w * h)) ** 0.5
    return page.render(scale=scale, may_draw_forms=True).to_pil().convert('RGB'), max(1, round(72 * scale))


def overlay(page, layer):
    """Lay an invisible text page from Tesseract over a PDF page, stretched to its visible area."""
    from pypdf import Transformation
    if page.rotation:
        page.transfer_rotation_to_content()
    box = page.cropbox
    sx = float(box.width) / float(layer.mediabox.width)
    sy = float(box.height) / float(layer.mediabox.height)
    page.merge_transformed_page(layer, Transformation().scale(sx, sy).translate(float(box.left), float(box.bottom)))


def save(writer):
    buf = io.BytesIO()
    writer.write(buf)
    return buf.getvalue()


# ---------- OCR ----------

def ocr(name, data, lang, folder):
    """A searchable PDF: (name, bytes). Images become one PDF each; PDF pages without text get a text layer."""
    exe = tesseract(lang)
    if PurePosixPath(name).suffix.lower() == '.pdf':
        return name, ocr_pdf(exe, data, lang, folder)
    path = folder / 'image.png'
    with Image.open(io.BytesIO(data), formats=images.INPUTS) as im:
        dpi = im.info.get('dpi', (0, 0))[0]
        dpi = round(dpi) if 70 <= dpi <= 1200 else OCR_DPI
        if im.format == 'JPEG' and im.mode in ('L', 'RGB') and im.getexif().get(0x0112, 1) == 1:
            path = folder / 'image.jpg'  # Tesseract puts JPEG into the PDF as it is
            path.write_bytes(data)
    if path.suffix == '.png':
        rgba = images.open_image(data)
        flat = Image.new('RGB', rgba.size, 'white')
        flat.paste(rgba, mask=rgba.getchannel('A'))
        flat.save(path, compress_level=6)
    try:
        return (PurePosixPath(name).stem or 'scan') + '.pdf', recognize(exe, path, lang, dpi, 'pdf')
    finally:
        path.unlink()


def ocr_pdf(exe, data, lang, folder):
    from pypdf import PdfReader, PdfWriter
    doc = open_pdf(data)
    layers = {}
    try:
        for index in range(len(doc)):
            page = doc[index]
            textpage = page.get_textpage()
            if not has_text(page_text(textpage)):
                image, dpi = render(page, OCR_DPI)
                path = folder / f'page-{index + 1}.png'
                image.save(path, compress_level=1)
                layers[index] = recognize(exe, path, lang, dpi, 'pdf', textonly=True)
                path.unlink()
            textpage.close()
            page.close()
    finally:
        doc.close()
    if not layers:
        return data
    writer = PdfWriter(clone_from=PdfReader(io.BytesIO(data)))
    for index, layer in layers.items():
        overlay(writer.pages[index], PdfReader(io.BytesIO(layer)).pages[0])
    return save(writer)


# ---------- Redaction ----------

EMAIL = re.compile(r'[\w.+-]+@[\w-]+(?:\.[\w-]+)+')
PHONE = re.compile(r'(?<![\w+])\+?\(?\d[\d  ().-]{7,}\d(?!\w)')
CARD = re.compile(r'(?<!\d)\d(?:[ -]?\d){12,18}(?!\d)')
IBAN = re.compile(r'(?<![A-Z0-9])[A-Z]{2}\d{2}(?: ?[A-Z0-9]){11,30}(?![A-Z0-9])')


def digits(text):
    return [int(c) for c in text if c.isdigit()]


def luhn(text):
    total = 0
    for i, d in enumerate(reversed(digits(text))):
        total += d if i % 2 == 0 else (d * 2 - 9 if d > 4 else d * 2)
    return total % 10 == 0


def iban(text):
    s = text.replace(' ', '')
    return int(''.join(str(int(c, 36)) for c in s[4:] + s[:4])) % 97 == 1


def rules(step):
    """(pattern, check) pairs for a redaction step."""
    found = []
    if step['emails']:
        found.append((EMAIL, None))
    if step['phones']:
        found.append((PHONE, lambda s: 9 <= len(digits(s)) <= 15))
    if step['cards']:
        found += [(CARD, luhn), (IBAN, iban)]
    words = sorted({w.strip() for w in step['words'].split(',') if w.strip()}, key=len, reverse=True)
    if words:
        body = '|'.join(r'\s+'.join(map(re.escape, w.split())) for w in words)
        found.append((re.compile(rf'(?<!\w)(?:{body})(?!\w)', re.IGNORECASE), None))
    return found


def matches(text, found):
    """Character ranges of text to hide."""
    return [m.span() for rx, ok in found for m in rx.finditer(text) if ok is None or ok(m.group())]


def merge(rects, pad):
    """Join neighbouring boxes of one match (letters, or words of a line, in any direction) and pad them."""
    out = []
    for l, t, r, b in rects:
        if out:
            L, T, R, B = out[-1]
            near = 0.5 * max(min(r - l, b - t), min(R - L, B - T))
            if l - near <= R and L - near <= r and t - near <= B and T - near <= b:
                out[-1] = (min(l, L), min(t, T), max(r, R), max(b, B))
                continue
        out.append((l, t, r, b))
    return [(l - pad, t - pad, r + pad, b + pad) for l, t, r, b in out]


def ocr_rects(exe, image, found, lang, dpi, folder):
    """Boxes, in pixels of image, that cover what Tesseract reads there and the rules find."""
    path = folder / 'redact.png'
    image.save(path, compress_level=1)
    try:
        tsv = recognize(exe, path, lang, dpi, 'tsv').decode('utf-8', 'replace')
    finally:
        path.unlink()
    text, owner, boxes, last = [], [], [], None
    for row in csv.reader(io.StringIO(tsv), delimiter='\t', quoting=csv.QUOTE_NONE):
        if len(row) < 12 or row[0] != '5' or not row[11].strip():
            continue
        line = tuple(row[1:5])
        if boxes:
            text.append(' ' if line == last else '\n')
            owner.append(None)
        l, t, w, h = map(int, row[6:10])
        text.append(row[11])
        owner += [len(boxes)] * len(row[11])
        boxes.append((l, t, l + w, t + h))
        last = line
    joined = ''.join(text)
    rects = []
    for a, b in matches(joined, found):
        hit = sorted({owner[i] for i in range(a, b) if owner[i] is not None})
        rects += merge([boxes[i] for i in hit], max(2, dpi // 50))
    return rects


def text_rects(page, textpage, spans, size):
    """Boxes, in pixels of the page drawn at size, over the characters in spans."""
    import pypdfium2.raw as raw
    w, h = size
    x, y = ctypes.c_int(), ctypes.c_int()

    def device(px, py):
        raw.FPDF_PageToDevice(page.raw, 0, 0, w, h, 0, px, py, ctypes.byref(x), ctypes.byref(y))
        return x.value, y.value

    rects = []
    for a, b in spans:
        boxes = []
        for i in range(a, b):
            left, bottom, right, top = textpage.get_charbox(i, loose=True)
            if right <= left or top <= bottom:
                continue
            (x1, y1), (x2, y2) = device(left, bottom), device(right, top)
            boxes.append((min(x1, x2), min(y1, y2), max(x1, x2), max(y1, y2)))
        rects += merge(boxes, 2)
    return rects


def black(image, rects):
    pen = ImageDraw.Draw(image)
    for rect in rects:
        pen.rectangle(rect, fill='black')
    return image


def redact(name, data, step, folder):
    """The file with matches blacked out: (name, bytes). Files without matches come back unchanged."""
    found = rules(step)
    if PurePosixPath(name).suffix.lower() == '.pdf':
        return name, redact_pdf(data, step, found, folder)
    exe = tesseract(step['lang'])
    image = images.open_image(data)
    rgb = Image.new('RGB', image.size, 'white')
    rgb.paste(image, mask=image.getchannel('A'))
    rects = ocr_rects(exe, rgb, found, step['lang'], OCR_DPI, folder)
    if not rects:
        return name, data
    return output_name(name), encode(name, black(image, rects))


def redact_pdf(data, step, found, folder):
    from pypdf import PdfReader, PdfWriter
    doc = open_pdf(data)
    pages, exe = {}, None
    try:
        for index in range(len(doc)):
            page = doc[index]
            textpage = page.get_textpage()
            text = page_text(textpage)
            if has_text(text):
                spans = matches(text, found)
                if spans:
                    image, dpi = render(page, REDACT_DPI)
                    pages[index] = (black(image, text_rects(page, textpage, spans, image.size)), dpi)
            else:
                exe = exe or tesseract(step['lang'])
                image, dpi = render(page, OCR_DPI)
                rects = ocr_rects(exe, image, found, step['lang'], dpi, folder)
                if rects:
                    pages[index] = (black(image, rects), dpi)
            textpage.close()
            page.close()
    finally:
        doc.close()
    if not pages:
        return data
    if exe is None and tools.find('tesseract'):
        exe = tesseract(step['lang'])
    writer = PdfWriter()
    for index, page in enumerate(PdfReader(io.BytesIO(data)).pages):
        if index in pages:
            image, dpi = pages[index]
            buf = io.BytesIO()
            image.save(buf, 'PDF', resolution=dpi, quality=85)
            page = writer.add_page(PdfReader(io.BytesIO(buf.getvalue())).pages[0])
            if exe:  # keep the rest of the page searchable
                path = folder / f'redacted-{index + 1}.png'
                image.save(path, compress_level=1)
                layer = recognize(exe, path, step['lang'], dpi, 'pdf', textonly=True)
                path.unlink()
                overlay(page, PdfReader(io.BytesIO(layer)).pages[0])
        else:
            page = writer.add_page(page)
        # Comments, links and form fields can hold the same data: they are removed.
        if '/Annots' in page:
            del page['/Annots']
    return save(writer)


# ---------- Faces ----------

@lru_cache
def cascades():
    import cv2
    root = cv2.data.haarcascades
    return (cv2.CascadeClassifier(root + 'haarcascade_frontalface_default.xml'),
            cv2.CascadeClassifier(root + 'haarcascade_profileface.xml'))


def face_boxes(image):
    """(x, y, w, h) of faces turned to the camera or in profile."""
    import cv2
    import numpy as np
    gray = np.asarray(image.convert('L'))
    factor = min(1.0, 1600 / max(gray.shape))
    if factor < 1:
        gray = cv2.resize(gray, None, fx=factor, fy=factor, interpolation=cv2.INTER_AREA)
    gray = cv2.equalizeHist(gray)
    h, w = gray.shape
    least = max(20, round(min(w, h) * 0.03))
    front, side = cascades()
    found = [tuple(b) for b in front.detectMultiScale(gray, 1.1, 5, minSize=(least, least))]
    found += [tuple(b) for b in side.detectMultiScale(gray, 1.1, 6, minSize=(least, least))]
    found += [(w - x - bw, y, bw, bh) for x, y, bw, bh in side.detectMultiScale(cv2.flip(gray, 1), 1.1, 6, minSize=(least, least))]
    return [tuple(round(int(v) / factor) for v in box) for box in found]


def hide_faces(name, data, style):
    """The image with faces blurred, pixelated or covered: (name, bytes, faces found)."""
    image = images.open_image(data)
    boxes = face_boxes(image)
    if not boxes:
        return name, data, 0
    W, H = image.size
    for x, y, w, h in boxes:
        box = (max(0, round(x - w * 0.15)), max(0, round(y - h * 0.25)), min(W, round(x + w * 1.15)), min(H, round(y + h * 1.2)))
        region = image.crop(box)
        rw, rh = region.size
        if style == 'blur':
            region = region.filter(ImageFilter.GaussianBlur(max(6, rw / 5)))
        elif style == 'pixel':
            cell = max(4, rw // 8)
            region = region.resize((max(1, rw // cell), max(1, rh // cell)), Image.Resampling.BOX).resize((rw, rh), Image.Resampling.NEAREST)
        else:
            region = Image.new('RGBA', region.size, 'black')
        mask = Image.new('L', region.size, 255 if style != 'blur' else 0)
        if style == 'blur':
            ImageDraw.Draw(mask).ellipse((0, 0, rw - 1, rh - 1), fill=255)
        image.paste(region, box[:2], mask)
    return output_name(name), encode(name, image), len(boxes)
