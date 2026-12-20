"""File steps in the editor: a ZIP of PDFs, and photos to a PDF next to image outputs."""
import io
import zipfile

import pytest
from playwright.sync_api import sync_playwright
from pypdf import PdfReader, PdfWriter

from forkframe import engine
from forkframe.graph import Invalid
from support import live_server, png, unzip


def archive(items):
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, 'w') as z:
        for n, d in items:
            z.writestr(n, d)
    return buf.getvalue()


def pdf(width):
    b = io.BytesIO()
    w = PdfWriter()
    w.add_blank_page(width, 120)
    w.write(b)
    return b.getvalue()


def test_unsafe_zip_is_refused(tmp_path):
    (tmp_path / 'bad.zip').write_bytes(archive([('../bad.txt', b'')]))
    g = {'version': 3, 'name': 'x', 'nodes': [{'id': 0, 'type': 'src', 'x': 0, 'y': 0},
                                             {'id': 1, 'type': 'unpack', 'parent': 0, 'x': 0, 'y': 0},
                                             {'id': 2, 'type': 'archive', 'parent': 1, 'x': 0, 'y': 0}]}
    with pytest.raises(Invalid):
        engine.run(g, {0: [('bad.zip', tmp_path / 'bad.zip')]}, tmp_path / 'run')


def test_files():
    source = archive([('z.pdf', pdf(310)), ('folder/a.pdf', pdf(210)), ('skip.txt', b'ignore')])
    with live_server() as srv, sync_playwright() as p:
        b = p.chromium.launch()
        page = b.new_page(viewport={'width': 1440, 'height': 900})
        page.set_default_timeout(8000)
        errors = []
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.goto(srv.url)
        page.evaluate("localStorage.clear();localStorage.guideSeen='yes'")
        page.reload()

        # A ZIP opens the Extract template; steps go between Extract and Save files.
        page.set_input_files('#files', dict(name='source.zip', mimeType='application/zip', buffer=source))
        page.wait_for_function("forkframe.graph().name==='Extract a ZIP'")
        page.click('#node1')
        page.click('.entry[data-type="filter"]')
        page.fill('#batch-extensions', 'pdf')
        page.press('#batch-extensions', 'Tab')
        for t in ['sort', 'merge', 'split', 'rename']:
            page.click(f'.entry[data-type="{t}"]')
        page.fill('#batch-pattern', 'Page-{n}')
        page.press('#batch-pattern', 'Tab')
        assert page.evaluate("forkframe.recipe()[0].map(v=>v.type).join()") == 'unpack,filter,sort,merge,split,rename,archive'

        # Files are not kept across reloads; the workflow is.
        page.reload()
        page.click('#node0')
        with page.expect_file_chooser() as chooser:
            page.click('#chooseFiles')
        chooser.value.set_files(dict(name='source.zip', mimeType='application/zip', buffer=source))
        page.wait_for_function("forkframe.source().name==='source.zip'")
        assert page.locator('#list button').all_inner_texts() == ['source.zip']
        with page.expect_download() as result:
            page.click('#run')
        files = unzip(result.value.path())
        assert list(files) == ['Page-001.pdf', 'Page-002.pdf']
        assert PdfReader(io.BytesIO(files['Page-001.pdf'])).pages[0].mediabox.width == 210
        assert page.inner_text('#node2 .badge') == '✓ 2'

        # Photos: a PDF branch from the source next to the image outputs.
        page.select_option('#preset', 'Web essentials')
        page.click('#node0')
        page.click('.entry[data-type="topdf"]')
        page.click('.entry[data-type="merge"]')
        assert sorted(page.evaluate("forkframe.recipe().map(r=>r.map(v=>v.type).join('>'))")) == \
            ['size>out', 'size>out', 'topdf>merge>archive']
        page.set_input_files('#files', [png('b.jpg', (40, 30), 'blue'), png('a.jpg', (40, 30), 'red')])
        page.wait_for_function('forkframe.source().width===40')
        with page.expect_download() as result:
            page.click('#run')
        files = unzip(result.value.path())
        print(sorted(files))
        pdfs = [n for n in files if n.endswith('.pdf')]
        assert len(pdfs) == 1 and len(PdfReader(io.BytesIO(files[pdfs[0]])).pages) == 2
        assert len(files) == 5
        assert not errors, errors
        b.close()
