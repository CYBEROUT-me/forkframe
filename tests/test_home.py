"""The quick tool on the home page: drop any file, pick an action, download; or open it in the editor."""
import io
import json
import subprocess
import tempfile
from pathlib import Path

from PIL import Image
from playwright.sync_api import sync_playwright
from pypdf import PdfReader, PdfWriter

from support import live_server, png, unzip


def probe(path):
    return json.loads(subprocess.check_output(['ffprobe', '-v', 'error', '-show_streams', '-show_format', '-of', 'json', str(path)]))


def pdf(pages):
    b = io.BytesIO()
    w = PdfWriter()
    for _ in range(pages):
        w.add_blank_page(200, 200)
    w.write(b)
    return dict(name=f'{pages}p.pdf', mimeType='application/pdf', buffer=b.getvalue())


def facts(page):
    """The details next to the preview as a dict of lower-case label to text."""
    return page.eval_on_selector_all('#quickFacts > div', "(n)=>Object.fromEntries(n.map(e=>[e.children[0].textContent.toLowerCase(), e.children[1].textContent]))")


def test_home():
    with tempfile.TemporaryDirectory() as root, live_server() as srv, sync_playwright() as p:
        root = Path(root)
        clip = root / 'clip.mp4'
        subprocess.run(['ffmpeg', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=15', '-f', 'lavfi', '-i',
                        'sine=frequency=440', '-t', '3', '-c:v', 'libx264', '-c:a', 'aac', str(clip)], check=True)
        b = p.chromium.launch()
        page = b.new_page(viewport={'width': 1440, 'height': 900})
        page.set_default_timeout(10000)
        errors = []
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.goto(srv.url + '/start')

        def run():
            with page.expect_download(timeout=20000) as out:
                page.click('#quickRun')
            page.wait_for_function("document.getElementById('quickStatus').textContent.startsWith('Done')")
            return out.value

        # One image: image actions only; Resize gives back one file, not a ZIP.
        page.set_input_files('#quickInput', png('photo.png', (300, 200), 'red'))
        page.wait_for_selector('#quickPreview')
        actions = page.locator('.action').evaluate_all('(n)=>n.map(e=>e.dataset.action)')
        assert actions[0] == 'convert-image' and 'trim' not in actions and 'merge' not in actions
        assert page.locator('#quickPreview[data-kind=image] canvas#liveAfter').count() == 1
        page.wait_for_function("document.getElementById('quickFacts').textContent.includes('300')")
        assert facts(page)['type'] == 'Image · PNG' and facts(page)['dimensions'] == '300 × 200 px'
        assert facts(page)['metadata'] == 'None found'
        # A PNG is not offered PNG as a target of Convert images.
        page.click('[data-action=convert-image]')
        assert 'png' not in page.locator('#q-fmt option').evaluate_all('(n)=>n.map(e=>e.value)')
        page.click('[data-action=resize]')
        page.fill('#q-w', '150')
        page.fill('#q-h', '150')
        result = run()
        assert result.suggested_filename == 'photo.webp'
        assert Image.open(result.path()).size == (150, 100)

        # Open in editor hands the workflow and the file over.
        page.click('#quickEdit')
        page.wait_for_url(srv.url + '/')
        page.wait_for_function("forkframe.source().name==='photo.png'")
        assert page.evaluate("forkframe.graph().nodes.map(n=>n.type).join()") == 'src,size,out'
        assert page.evaluate("forkframe.node(1).w") == 150
        page.goto(srv.url + '/start')

        # A video: trim to MP4, and a frame as JPEG.
        page.set_input_files('#quickInput', str(clip))
        page.wait_for_selector('#quickPreview video')
        page.click('[data-action=trim]')
        page.fill('#q-start', '1')
        page.fill('#q-end', '2')
        result = run()
        assert result.suggested_filename == 'clip.mp4'
        assert abs(float(probe(result.path())['format']['duration']) - 1) < .15
        assert page.locator('#recent li').count() == 2
        page.click('[data-action=cover]')
        result = run()
        assert result.suggested_filename == 'clip.jpeg' and Image.open(result.path()).size == (320, 180)

        # Two PDFs: Merge needs both; with one, it is not offered.
        page.set_input_files('#quickInput', [pdf(1), pdf(2)])
        page.wait_for_selector('[data-action=merge]')
        page.click('[data-action=merge]')
        result = run()
        assert len(PdfReader(result.path()).pages) == 3
        page.set_input_files('#quickInput', pdf(2))
        page.wait_for_selector('[data-action=split]')
        assert page.locator('[data-action=merge]').count() == 0
        page.click('[data-action=split]')
        assert len(unzip(run().path())) == 2

        # PDF pages as images, and the text of the same PDF.
        page.set_input_files('#quickInput', pdf(2))
        page.wait_for_selector('[data-action=pdf-images]')
        offered = page.locator('.action').evaluate_all('(n)=>n.map(e=>e.dataset.action)')
        assert offered[0] == 'pdf-images' and {'extract-text', 'privacy', 'split'} <= set(offered)
        page.click('[data-action=pdf-images]')
        page.select_option('#q-dpi', '72')
        page.fill('#q-pages', '2')
        result = run()
        assert result.suggested_filename == '2p-002.jpeg' and Image.open(result.path()).size == (200, 200)

        # A CSV: its first lines are shown; it becomes an Excel file. Nothing to remove from it.
        page.set_input_files('#quickInput', dict(name='people.csv', mimeType='text/csv', buffer='name,age\nAnna,30\n'.encode()))
        page.wait_for_selector('#quickPreview table.sheet')
        assert 'Anna' in page.inner_text('#quickPreview table')
        assert facts(page) == dict(type='Table · CSV', size='1 KB', rows='1', columns='2', modified=facts(page)['modified'])
        assert page.locator('.action').evaluate_all('(n)=>n.map(e=>e.dataset.action)') == ['convert-table', 'office']
        result = run()
        assert result.suggested_filename == 'people.xlsx'
        from openpyxl import load_workbook
        assert [list(r) for r in load_workbook(io.BytesIO(result.path().read_bytes())).active.iter_rows(values_only=True)] == [['name', 'age'], ['Anna', 30]]

        # Mixed files: only actions for any file.
        page.set_input_files('#quickInput', [pdf(1), png('a.png')])
        page.wait_for_selector('[data-action=zip]')
        assert page.locator('.action').evaluate_all('(n)=>n.map(e=>e.dataset.action)') == ['ocr', 'privacy', 'redact', 'rename', 'zip']
        for w in [390, 1280]:
            page.set_viewport_size(dict(width=w, height=850))
            assert page.evaluate('document.documentElement.scrollWidth') <= w
        assert not errors, errors

        # Recent keeps metadata only, newest first, and can be cleared.
        saved = page.evaluate("localStorage.getItem('forkframe.recent')")
        stored = json.loads(saved)
        assert [r['result'] for r in stored][:2] == ['people.xlsx', '2p-002.jpeg'] and len(stored) == 7
        assert stored[0]['files'] == [dict(name='people.csv', size=len('name,age\nAnna,30\n'), type='CSV')]
        assert all(set(f) == {'name', 'size', 'type'} for r in stored for f in r['files'])
        assert 'not kept' in page.inner_text('#recent')
        page.click('#recentClear')
        assert page.locator('#recent').count() == 0 and page.evaluate("localStorage.getItem('forkframe.recent')") is None
        b.close()


def jpeg(name, gps=False, size=(64, 48)):
    """A JPEG upload; with gps it carries a camera and a position."""
    buf = io.BytesIO()
    exif = Image.Exif()
    if gps:
        exif[0x010F], exif[0x0110] = 'Canon', 'Canon EOS R5'
        exif.get_ifd(0x8825).update({1: 'N', 2: (52.0, 31.0, 12.0), 3: 'E', 4: (13.0, 24.0, 0.0)})
    Image.new('RGB', size, 'blue').save(buf, 'JPEG', **(dict(exif=exif) if gps else {}))
    return dict(name=name, mimeType='image/jpeg', buffer=buf.getvalue())


def archive(name, entries):
    import zipfile
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, 'w', zipfile.ZIP_DEFLATED) as z:
        for entry, data in entries.items():
            z.writestr(entry, data)
    return dict(name=name, mimeType='application/octet-stream', buffer=buf.getvalue())


def test_home_preview():
    """Every kind of file is shown with its details, and actions that would do nothing are not offered."""
    from openpyxl import Workbook
    with tempfile.TemporaryDirectory() as root, live_server() as srv, sync_playwright() as p:
        wav = Path(root) / 'tone.wav'
        subprocess.run(['ffmpeg', '-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440', '-t', '2', str(wav)], check=True)
        book = io.BytesIO()
        sheet = Workbook().active
        sheet.title = 'People'
        for row in [['name', 'age'], ['Anna', 30], ['Ben', 41], ['Cleo', 25]]:
            sheet.append(row)
        sheet.parent.save(book)
        docx = archive('letter.docx', {'word/document.xml': '<w:document><w:body><w:p><w:r><w:t>Dear Anna,</w:t></w:r></w:p><w:p><w:r><w:t>See you soon.</w:t></w:r></w:p></w:body></w:document>'})
        b = p.chromium.launch()
        page = b.new_page(viewport={'width': 1280, 'height': 900})
        page.set_default_timeout(10000)
        errors = []
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.goto(srv.url + '/start')
        offered = lambda: page.locator('.action').evaluate_all('(n)=>n.map(e=>e.dataset.action)')
        def show(files, kind):
            """Choose a file and wait until its own preview has read it (the last one can still be on screen)."""
            name = files['name'] if isinstance(files, dict) else Path(files).name
            page.set_input_files('#quickInput', files)
            page.wait_for_selector(f'#quickPreview[data-kind={kind}][data-file="{name}"][data-ready]')

        # A photo with GPS and a camera: found, flagged, and Remove metadata is offered.
        show(jpeg('trip.jpg', gps=True), 'image')
        page.wait_for_function("document.getElementById('quickFacts').textContent.includes('GPS')")
        assert facts(page)['dimensions'] == '64 × 48 px' and 'Camera Canon EOS R5' in facts(page)['metadata']
        assert 'GPS location' in page.inner_text('#metaAlert') and 'privacy' in offered()
        page.click('#metaAlert button')
        assert page.get_attribute('[data-action=privacy]', 'aria-pressed') == 'true'
        # The same photo without them: nothing to remove, so the action is not offered.
        show(jpeg('clean.jpg'), 'image')
        page.wait_for_function("document.getElementById('quickFacts').textContent.includes('None found')")
        page.wait_for_function("!document.querySelector('[data-action=privacy]')")
        assert 'convert-image' in offered() and page.locator('#metaAlert').count() == 0
        assert 'jpeg' not in page.locator('#q-fmt option').evaluate_all('(n)=>n.map(e=>e.value)')

        # A one-page PDF cannot be split; a PDF shows its pages and a viewer.
        show(pdf(1), 'pdf')
        page.wait_for_function("document.getElementById('quickFacts').textContent.includes('1')")
        assert facts(page)['pages'] == '1' and page.locator('#quickPreview iframe').count() == 1
        assert 'split' not in offered() and 'pdf-images' in offered()
        show(pdf(3), 'pdf')
        page.wait_for_function("document.getElementById('quickFacts').textContent.includes('3')")
        assert facts(page)['pages'] == '3' and 'split' in offered()

        # Audio: a player and its length.
        show(dict(name='tone.wav', mimeType='audio/wav', buffer=wav.read_bytes()), 'audio')
        page.wait_for_function("document.getElementById('quickFacts').textContent.includes('0:02')")
        assert page.locator('#quickPreview audio').count() == 1 and facts(page)['duration'] == '0:02'
        assert 'extract-audio' in offered() and 'wav' not in page.locator('#q-fmt option').evaluate_all('(n)=>n.map(e=>e.value)')

        # Tables: CSV, XLSX and JSON as a grid with counts.
        show(dict(name='data.json', mimeType='application/json', buffer=b'[{"a":1,"b":"x"},{"a":2,"b":"y"}]'), 'table')
        assert facts(page)['rows'] == '2' and facts(page)['columns'] == '2'
        assert page.locator('#quickPreview th:has-text("b")').count() == 1
        assert 'json' not in page.locator('#q-fmt option').evaluate_all('(n)=>n.map(e=>e.value)')
        show(dict(name='people.xlsx', mimeType='application/octet-stream', buffer=book.getvalue()), 'table')
        assert facts(page)['rows'] == '3' and facts(page)['columns'] == '2' and facts(page)['sheet'] == 'People'
        assert 'Cleo' in page.inner_text('#quickPreview table.sheet')
        show(dict(name='wide.csv', mimeType='text/csv', buffer=('\n'.join(','.join(f'r{r}c{c}' for c in range(30)) for r in range(300))).encode()), 'table')
        assert facts(page)['rows'] == '299' and facts(page)['columns'] == '30'
        assert page.evaluate("(()=>{const e=document.querySelector('.sheetBox');return e.scrollWidth>e.clientWidth&&e.scrollHeight>e.clientHeight})()")

        # A ZIP lists its entries from the central directory; it can only be extracted.
        show(archive('bundle.zip', {'docs/a.txt': 'hello', 'b.bin': b'x' * 2000}), 'zip')
        assert [t.strip() for t in page.locator('.entries li span').all_inner_texts()] == ['docs/a.txt', 'b.bin']
        assert facts(page)['files'] == '2' and offered() == ['extract']

        # Text, Markdown and Word text.
        show(dict(name='notes.md', mimeType='text/markdown', buffer=b'# Title\n\nSome words\n'), 'text')
        assert '# Title' in page.inner_text('#quickPreview pre.peek') and facts(page)['lines'] == '3'
        show(docx, 'text')
        assert 'Dear Anna,\nSee you soon.' in page.inner_text('#quickPreview pre.peek') and facts(page)['words'] == '5'

        # Anything else: its type and size.
        show(dict(name='blob.xyz', mimeType='application/octet-stream', buffer=b'\x00' * 3000), 'file')
        assert facts(page)['type'] == 'File · XYZ' and facts(page)['size'] == '3 KB' and offered() == []

        # Several files: a gallery to switch between them; a lone ZIP never gets "Put in a ZIP".
        page.set_input_files('#quickInput', [jpeg('one.jpg', gps=True), jpeg('two.jpg'), png('three.png')])
        page.wait_for_selector('#fileList li:nth-child(3)')
        assert page.locator('#fileList img').count() == 3
        page.click('#fileList li:nth-child(3) button')
        page.wait_for_function("document.getElementById('quickFacts').textContent.includes('PNG')")
        assert facts(page)['type'] == 'Image · PNG' and 'zip' in offered() and 'privacy' in offered()
        for w in [390, 1280]:
            page.set_viewport_size(dict(width=w, height=850))
            assert page.evaluate('document.documentElement.scrollWidth') <= w
        assert not errors, errors
        b.close()
