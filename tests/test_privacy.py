"""Privacy steps: OCR, redaction, hiding faces, office files to PDF and PDF/A.

Steps that need Tesseract, LibreOffice or Ghostscript are skipped where the
program is missing; CI and the Docker image have them.
"""
import io
import re
import zipfile

import pypdfium2 as pdfium
import pytest
from PIL import Image, ImageDraw, ImageFont
from pypdf import PdfReader, PdfWriter
from pypdf.generic import DictionaryObject, NameObject, StreamObject

from forkframe import engine
from forkframe.graph import Invalid, validate
from forkframe.ops import office, privacy, tools

needs = {key: pytest.mark.skipif(not tools.find(key), reason=tools.NAMES[key] + ' is not installed')
         for key in tools.PROGRAMS}
STEP = dict(emails=True, phones=True, cards=True, words='Project Falcon', lang='eng')


def text_pdf(*pages, rotate=0, link=False):
    """A PDF with Helvetica text: each page is a list of lines."""
    w = PdfWriter()
    font = w._add_object(DictionaryObject({NameObject('/Type'): NameObject('/Font'), NameObject('/Subtype'): NameObject('/Type1'),
                                           NameObject('/BaseFont'): NameObject('/Helvetica')}))
    for lines in pages:
        page = w.add_blank_page(612, 792)
        page[NameObject('/Resources')] = DictionaryObject({NameObject('/Font'): DictionaryObject({NameObject('/F1'): font})})
        body = b'BT /F1 14 Tf 72 700 Td ' + b' 0 -24 Td '.join(b'(' + line.encode('latin-1') + b') Tj' for line in lines) + b' ET'
        content = StreamObject()
        content.set_data(body)
        page[NameObject('/Contents')] = w._add_object(content)
        if rotate:
            page.rotate(rotate)
        if link:
            w.add_uri(len(w.pages) - 1, 'https://example.com/john', [72, 690, 300, 720])
    buf = io.BytesIO()
    w.write(buf)
    return buf.getvalue()


def picture(lines, size=(1700, 600)):
    """A white image with large black text, like a scan at 300 DPI."""
    image = Image.new('RGB', size, 'white')
    pen = ImageDraw.Draw(image)
    font = ImageFont.load_default(56)
    for i, line in enumerate(lines):
        pen.text((80, 80 + i * 110), line, fill='black', font=font)
    return image


def png(image):
    buf = io.BytesIO()
    image.save(buf, 'PNG', dpi=(300, 300))
    return buf.getvalue()


def scanned_pdf(image, rotate=0):
    buf = io.BytesIO()
    image.save(buf, 'PDF', resolution=300)
    if not rotate:
        return buf.getvalue()
    w = PdfWriter(clone_from=PdfReader(buf))
    w.pages[0].rotate(rotate)
    out = io.BytesIO()
    w.write(out)
    return out.getvalue()


def docx(text):
    """A Word file with one paragraph, complete enough for LibreOffice."""
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, 'w') as z:
        z.writestr('[Content_Types].xml', '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
                   '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
                   '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>')
        z.writestr('_rels/.rels', '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
                   '<Relationship Id="r1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>')
        z.writestr('word/document.xml', '<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
                   f'<w:body><w:p><w:r><w:t>{text}</w:t></w:r></w:p></w:body></w:document>')
    return buf.getvalue()


def archival(data):
    """True for PDF/A-2 with an output intent."""
    root = PdfReader(io.BytesIO(data)).trailer['/Root']
    xmp = root['/Metadata'].get_object().get_data()
    return '/OutputIntents' in root and re.search(rb'pdfaid:part(>|=["\'])2', xmp) is not None


def texts(data):
    return [page.extract_text() for page in PdfReader(io.BytesIO(data)).pages]


def astronaut():
    from skimage import data
    buf = io.BytesIO()
    Image.fromarray(data.astronaut()).save(buf, 'PNG')
    return buf.getvalue()


# ---------- Without external programs ----------

def test_rules():
    found = privacy.rules(STEP)
    text = ('Mail john.doe@example.com or call +1 (415) 555-0123. Card 4111 1111 1111 1111, not 4111 1111 1111 1112. '
            'IBAN DE89 3704 0044 0532 0130 00, not DE89 3704 0044 0532 0130 01. Order 2024-01-15. project   falcon starts.')
    hits = sorted(text[a:b] for a, b in privacy.matches(text, found))
    assert hits == ['+1 (415) 555-0123', '4111 1111 1111 1111', 'DE89 3704 0044 0532 0130 00', 'john.doe@example.com',
                    'project   falcon']
    assert privacy.matches('Only words here', privacy.rules(dict(STEP, words=''))) == []


def test_graph_settings():
    def check(type, **params):
        return validate({'version': 3, 'name': 'x', 'nodes': [{'id': 0, 'type': 'src', 'x': 0, 'y': 0},
                                                              {'id': 1, 'type': type, 'parent': 0, 'x': 0, 'y': 0, **params}]})
    check('ocr', lang='rus+eng')
    check('redact', **STEP)
    check('redact', **dict(STEP, emails=False, phones=False, cards=False))
    check('faces', style='pixel')
    check('docpdf', pdfa=True)
    check('pdfa')
    for bad in [('ocr', dict(lang='russian')), ('ocr', dict(lang='eng;rm')), ('faces', dict(style='paint')),
                ('redact', dict(STEP, emails=False, phones=False, cards=False, words=' , ')),
                ('redact', dict(STEP, cards='yes')), ('docpdf', dict(pdfa=1))]:
        with pytest.raises(Invalid):
            check(bad[0], **bad[1])


def test_redact_text_pdf(tmp_path, monkeypatch):
    monkeypatch.setattr(tools, 'find', lambda key: None)  # text layers need no OCR
    data = text_pdf(['Contact: john.doe@example.com', 'Phone +1 415 555 0123', 'Card 4111 1111 1111 1111', 'Project Falcon is secret'],
                    ['This page has nothing to hide at all.'], link=True)
    name, out = privacy.redact('a.pdf', data, STEP, tmp_path)
    first, second = texts(out)
    assert name == 'a.pdf' and first == '' and 'nothing to hide' in second
    reader = PdfReader(io.BytesIO(out))
    assert all('/Annots' not in page for page in reader.pages)
    # The words are under black boxes; the rest of the page is white.
    image = pdfium.PdfDocument(out)[0].render(scale=1).to_pil().convert('L')
    assert image.getpixel((200, 88)) < 40 and image.getpixel((40, 40)) > 240
    # A file with nothing to find comes back as it was.
    clean = text_pdf(['Nothing personal on this page at all.'])
    assert privacy.redact('b.pdf', clean, STEP, tmp_path)[1] == clean


def test_redact_rotated_page(tmp_path, monkeypatch):
    monkeypatch.setattr(tools, 'find', lambda key: None)
    data = text_pdf(['Write to john.doe@example.com today please'], rotate=90)
    original = pdfium.PdfDocument(data)[0]
    _, out = privacy.redact('r.pdf', data, STEP, tmp_path)
    page = pdfium.PdfDocument(out)[0]
    assert [round(v) for v in page.get_size()] == [round(v) for v in original.get_size()] == [792, 612]
    image = page.render(scale=1).to_pil().convert('L')
    textpage = original.get_textpage()
    text = privacy.page_text(textpage)
    start = text.index('john')
    rects = privacy.text_rects(original, textpage, [(start, start + 20)], image.size)
    l, t, r, b = rects[0]
    assert r - l < b - t  # the line runs down the turned page
    assert image.getpixel(((l + r) // 2, (t + b) // 2)) < 40


def test_hide_faces():
    data = astronaut()
    for style in privacy.STYLES:
        name, out, count = privacy.hide_faces('astronaut.png', data, style)
        assert name == 'astronaut.png' and count >= 1
        before, after = Image.open(io.BytesIO(data)).convert('RGB'), Image.open(io.BytesIO(out)).convert('RGB')
        x, y, w, h = privacy.face_boxes(before)[0]
        diff = sum(abs(a - b) for a, b in zip(before.crop((x, y, x + w, y + h)).tobytes(), after.crop((x, y, x + w, y + h)).tobytes()))
        assert diff / (w * h * 3) > 8, style
        assert before.getpixel((500, 500)) == after.getpixel((500, 500))
    plain = png(Image.new('RGB', (300, 200), 'skyblue'))
    assert privacy.hide_faces('sky.heic', plain, 'blur') == ('sky.heic', plain, 0)
    assert privacy.hide_faces('a.heic', data, 'box')[0] == 'a.png'


def test_engine_runs_privacy_steps(tmp_path, monkeypatch):
    monkeypatch.setattr(tools, 'find', lambda key: None)
    g = {'version': 3, 'name': 'Privacy', 'nodes': [
        {'id': 0, 'type': 'src', 'x': 0, 'y': 0},
        {'id': 1, 'type': 'faces', 'parent': 0, 'x': 0, 'y': 0, 'style': 'pixel'},
        {'id': 7, 'type': 'filter', 'parent': 0, 'x': 0, 'y': 0, 'extensions': 'pdf', 'contains': ''},
        {'id': 2, 'type': 'redact', 'parent': 7, 'x': 0, 'y': 0, **STEP},
        {'id': 3, 'type': 'archive', 'parent': 1, 'x': 0, 'y': 0},
        {'id': 4, 'type': 'archive', 'parent': 2, 'x': 0, 'y': 0},
        {'id': 5, 'type': 'ocr', 'parent': 0, 'x': 0, 'y': 0, 'lang': 'eng'},
        {'id': 6, 'type': 'archive', 'parent': 5, 'x': 0, 'y': 0},
    ]}
    inbox = tmp_path / 'in'
    inbox.mkdir()
    (inbox / 'crew.png').write_bytes(astronaut())
    (inbox / 'memo.pdf').write_bytes(text_pdf(['Mail john.doe@example.com now', 'and keep the rest of it.']))
    sources = {0: [(p.name, p) for p in inbox.iterdir()]}
    # OCR needs Tesseract: the run fails at that step with a message that says so.
    with pytest.raises(Invalid, match='Tesseract') as err:
        engine.run(g, sources, tmp_path / 'w1')
    assert err.value.node == 5
    g['nodes'] = g['nodes'][:6]
    result = engine.run(g, sources, tmp_path / 'w2')
    with zipfile.ZipFile(result.path) as z:
        assert sorted(z.namelist()) == ['1/crew.png', '2/memo.pdf']
        assert 'john' not in texts(z.read('2/memo.pdf'))[0]
    assert result.report[1] == {'done': 1, 'skipped': 1} and result.report[2] == {'done': 1, 'skipped': 0}


def test_missing_programs(tmp_path, monkeypatch):
    monkeypatch.setattr(tools, 'find', lambda key: None)
    with pytest.raises(ValueError, match='needs LibreOffice'):
        office.to_pdf('a.docx', docx('x'), tmp_path)
    with pytest.raises(ValueError, match='needs Ghostscript'):
        office.pdfa('a.pdf', text_pdf(['x']), tmp_path)
    with pytest.raises(ValueError, match='needs Tesseract'):
        privacy.redact('scan.pdf', scanned_pdf(picture(['john.doe@example.com'])), STEP, tmp_path)


# ---------- With Tesseract, LibreOffice and Ghostscript ----------

@needs['tesseract']
def test_ocr_image_and_scans(tmp_path):
    lines = ['Invoice for Forkframe GmbH', 'Payment due in thirty days']
    name, out = privacy.ocr('scan.png', png(picture(lines)), 'eng', tmp_path)
    assert name == 'scan.pdf' and 'Forkframe' in texts(out)[0]
    # Pages that already have text stay as they were; scans get a text layer, also when turned.
    w = PdfWriter()
    for data in (text_pdf(['Typed page with plenty of text on it']), scanned_pdf(picture(lines)), scanned_pdf(picture(lines), rotate=90)):
        w.append(PdfReader(io.BytesIO(data)))
    buf = io.BytesIO()
    w.write(buf)
    name, out = privacy.ocr('mixed.pdf', buf.getvalue(), 'eng', tmp_path)
    typed, scan, turned = texts(out)
    assert 'Typed page' in typed and 'Forkframe' in scan and 'Payment' in turned
    found = pdfium.PdfDocument(out)[2].get_textpage().search('Forkframe').get_next()
    assert found is not None
    with pytest.raises(ValueError, match='no language data for xyz'):
        privacy.ocr('scan.png', png(picture(lines)), 'xyz', tmp_path)


@needs['tesseract']
def test_redact_scans(tmp_path):
    image = picture(['Write to john.doe@example.com', 'or to the office in Berlin'])
    name, out = privacy.redact('scan.png', png(image), STEP, tmp_path)
    assert name == 'scan.png'
    again = privacy.ocr('check.png', out, 'eng', tmp_path)[1]
    assert 'john' not in texts(again)[0] and 'Berlin' in texts(again)[0]
    _, out = privacy.redact('scan.pdf', scanned_pdf(image), STEP, tmp_path)
    left = texts(out)[0]
    assert 'john' not in left and 'Berlin' in left  # the redacted page keeps a text layer


@needs['soffice']
def test_office_to_pdf(tmp_path):
    name, out = office.to_pdf('letter.docx', docx('Hello from Word'), tmp_path)
    assert name == 'letter.pdf' and 'Hello from Word' in texts(out)[0]
    name, out = office.to_pdf('table.csv', 'Name,City\nAnna,Zürich\n'.encode(), tmp_path, pdfa=True)
    assert 'Zürich' in texts(out)[0] and archival(out)
    with pytest.raises(ValueError, match='takes Word'):
        office.to_pdf('photo.png', b'x', tmp_path)


@needs['gs']
def test_pdfa(tmp_path):
    name, out = office.pdfa('memo.pdf', text_pdf(['Keep this for ten years']), tmp_path)
    assert name == 'memo.pdf' and 'ten years' in texts(out)[0] and archival(out)
    with pytest.raises(ValueError, match='Unlock'):
        w = PdfWriter(clone_from=PdfReader(io.BytesIO(out)))
        w.encrypt('secret')
        buf = io.BytesIO()
        w.write(buf)
        office.pdfa('locked.pdf', buf.getvalue(), tmp_path)
