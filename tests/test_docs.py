"""Remove metadata, PDF to images, Convert table and Extract text: operations and engine."""
import io
import json
import zipfile

import pytest
from PIL import Image
from PIL.PngImagePlugin import PngInfo
from pypdf import PdfReader, PdfWriter

from forkframe import engine
from forkframe.graph import Invalid, media_of, validate
from forkframe.ops import docs


def photo(fmt='JPEG', **extra):
    """A photo taken sideways, with camera, GPS and editor details."""
    exif = Image.Exif()
    exif[0x0112] = 6
    exif[0x010F] = 'Canon'
    exif[0x8825] = {1: 'N', 2: (55.0, 45.0, 0.0)}
    buf = io.BytesIO()
    Image.new('RGB', (40, 20), 'red').save(buf, fmt, exif=exif.tobytes(), **extra)
    return buf.getvalue()


def pdf(pages=3, **meta):
    w = PdfWriter()
    for _ in range(pages):
        w.add_blank_page(200, 300)
    if meta:
        w.add_metadata({'/' + k: v for k, v in meta.items()})
    buf = io.BytesIO()
    w.write(buf)
    return buf.getvalue()


def docx(text='Hello', author='Alice'):
    buf = io.BytesIO()
    w = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
    with zipfile.ZipFile(buf, 'w') as z:
        z.writestr('word/document.xml', f'<w:document xmlns:w="{w}"><w:body><w:p><w:r><w:t>{text}</w:t></w:r><w:r><w:tab/>'
                                        '<w:t>world</w:t></w:r></w:p><w:p><w:r><w:t>Line 2</w:t></w:r></w:p></w:body></w:document>')
        z.writestr('docProps/core.xml', f'<cp:coreProperties xmlns:cp="c" xmlns:dc="d"><dc:creator>{author}</dc:creator></cp:coreProperties>')
        z.writestr('docProps/app.xml', '<Properties><Company>ACME</Company><Pages>1</Pages></Properties>')
    return buf.getvalue()


@pytest.mark.parametrize('ext,fmt,extra', [('jpg', 'JPEG', {'comment': b'secret'}), ('png', 'PNG', {}),
                                           ('webp', 'WEBP', {'xmp': b'<x>secret</x>'}), ('tiff', 'TIFF', {}),
                                           ('avif', 'AVIF', {}), ('heic', 'HEIF', {})])
def test_strip_keeps_pictures_upright(ext, fmt, extra):
    if fmt == 'PNG':
        info = PngInfo()
        info.add_text('Author', 'secret')
        extra = {'pnginfo': info}
    raw = photo(fmt, **extra)
    out = docs.strip_metadata('a.' + ext, raw)
    assert b'Canon' not in out and b'secret' not in out
    im = Image.open(io.BytesIO(out))
    exif = dict(im.getexif())
    assert 0x8825 not in exif and 0x010F not in exif
    # Byte-level formats keep the orientation tag; the others are re-encoded already turned.
    assert exif.get(0x0112) == 6 if ext in ('jpg', 'png', 'webp') else im.size == (20, 40)
    if ext == 'jpg':
        assert raw[raw.find(b'\xff\xda'):] == out[out.find(b'\xff\xda'):], 'JPEG pixels must stay untouched'


def test_strip_documents():
    out = docs.strip_metadata('d.pdf', pdf(Author='Alice', Title='Secret'))
    assert b'Alice' not in out and len(PdfReader(io.BytesIO(out)).pages) == 3
    out = docs.strip_metadata('r.docx', docx())
    assert b'Alice' not in out and b'ACME' not in out
    assert docs.extract_text('r.docx', out)[1] == b'Hello\tworld\nLine 2'
    assert docs.strip_metadata('notes.txt', b'plain') == b'plain'


def test_pdf_pages_and_tables():
    pages = docs.pdf_images('d.pdf', pdf(), 144, '1, 3-9')
    assert [(n, Image.open(io.BytesIO(d)).size) for n, d in pages] == [('d-001.png', (400, 600)), ('d-003.png', (400, 600))]
    for bad in ('0', 'a', '3-1'):
        with pytest.raises(ValueError, match='1, 3-5'):
            docs.page_numbers(bad, 3)
    with pytest.raises(ValueError, match='exist'):
        docs.page_numbers('5', 3)

    people = 'name;age;code\nÆsa;30;007\nBob;41.5;12\n'.encode()
    name, data = docs.convert_table('people.csv', people, 'xlsx')
    assert name == 'people.xlsx'
    assert docs.read_table(name, data) == [['name', 'age', 'code'], ['Æsa', 30, '007'], ['Bob', 41.5, 12]]
    assert json.loads(docs.convert_table('people.csv', people, 'json')[1]) == [
        {'name': 'Æsa', 'age': 30, 'code': '007'}, {'name': 'Bob', 'age': 41.5, 'code': 12}]
    assert docs.convert_table('a.json', b'{"items": [{"a": 1, "b": {"c": 2}}, {"a": 3}]}', 'csv')[1] == \
        '﻿a,b\r\n1,"{""c"": 2}"\r\n3,\r\n'.encode()
    with pytest.raises(ValueError, match='list of rows'):
        docs.read_table('a.json', b'"text"')


def test_new_nodes_in_a_graph(tmp_path):
    def node(id, type, parent=0, **params):
        return {'id': id, 'type': type, 'parent': parent, 'x': 0, 'y': 0, **params}

    g = {'version': 3, 'name': 'Docs', 'nodes': [
        {'id': 0, 'type': 'src', 'x': 0, 'y': 0},
        node(1, 'strip'), node(2, 'archive', 1),
        node(3, 'pdfimg', dpi=72, pages=''), node(4, 'mono', 3), node(5, 'out', 4, fmt='jpeg', q=80),
        node(6, 'table', fmt='xlsx'), node(7, 'archive', 6),
        node(8, 'text'), node(9, 'archive', 8)]}
    validate(g)
    for name, data in [('photo.jpg', photo()), ('d.pdf', pdf(2, Author='Alice')), ('t.csv', b'a,b\n1,2\n'),
                       ('r.docx', docx()), ('clip.mp4', b'not used')]:
        (tmp_path / name).write_bytes(data)
    sources = {0: [(p.name, p) for p in sorted(tmp_path.iterdir())]}
    result = engine.run(g, sources, tmp_path / 'run')
    with zipfile.ZipFile(result.path) as z:
        files = sorted(z.namelist())
        assert files == ['1/d.pdf', '1/photo.jpg', '1/r.docx', '1/t.csv', '2/d-001.jpeg', '2/d-002.jpeg',
                         '3/t.xlsx', '4/d.txt', '4/r.txt'], files
        assert b'Alice' not in z.read('1/d.pdf') and b'Canon' not in z.read('1/photo.jpg')
        assert Image.open(io.BytesIO(z.read('2/d-001.jpeg'))).size == (200, 300)
        assert z.read('4/r.txt') == b'Hello\tworld\nLine 2'
    assert result.report[1] == {'done': 4, 'skipped': 1}
    assert result.report[6] == {'done': 1, 'skipped': 4}
    assert media_of('t.XLSX') == 'table' and media_of('r.md') == 'doc'
    for bad in (node(3, 'pdfimg', dpi=600, pages=''), node(3, 'pdfimg', dpi=72, pages='one'), node(6, 'table', fmt='ods')):
        with pytest.raises(Invalid):
            validate({**g, 'nodes': [n if n['id'] != bad['id'] else bad for n in g['nodes']]})
