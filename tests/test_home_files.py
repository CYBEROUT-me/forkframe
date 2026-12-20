"""The home page's file set and results: add, remove, reorder, drop, paste; preview the result and keep working on it."""
import io
import json

from PIL import Image
from playwright.sync_api import sync_playwright
from pypdf import PdfReader, PdfWriter

from support import live_server, png


def pdf(name, pages, side):
    b = io.BytesIO()
    w = PdfWriter()
    for _ in range(pages):
        w.add_blank_page(side, side)
    w.write(b)
    return dict(name=name, mimeType='application/pdf', buffer=b.getvalue())


def names(page):
    return page.locator('#fileList .fileName').all_inner_texts()


def offered(page):
    return page.locator('.action').evaluate_all('(n)=>n.map(e=>e.dataset.action)')


# A file put on a DataTransfer in the page, as a drop or a paste would carry it.
CARRY = """([kind, name]) => {
  const dt = new DataTransfer();
  const c = document.createElement('canvas'); c.width = 40; c.height = 30;
  const data = atob(c.toDataURL('image/png').split(',')[1]);
  dt.items.add(new File([Uint8Array.from(data, (ch) => ch.charCodeAt(0))], name, { type: 'image/png' }));
  if (kind === 'paste') document.body.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true }));
  else for (const type of ['dragenter', 'dragover', 'drop']) document.body.dispatchEvent(new DragEvent(type, { dataTransfer: dt, bubbles: true, cancelable: true }));
}"""


def test_file_set_and_results():
    with live_server() as srv, sync_playwright() as p:
        b = p.chromium.launch()
        page = b.new_page(viewport={'width': 1280, 'height': 900})
        page.set_default_timeout(10000)
        errors = []
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.goto(srv.url + '/start')

        def run():
            with page.expect_download(timeout=20000) as out:
                page.click('#quickRun')
            page.wait_for_selector('#resultCard')
            return out.value

        # Order is the user's: moving a file with Alt+Arrow changes the order of the merged pages.
        page.set_input_files('#quickInput', [pdf('a.pdf', 1, 100), pdf('b.pdf', 2, 300)])
        page.wait_for_selector('#fileList li:nth-child(2)')
        assert names(page) == ['a.pdf', 'b.pdf']
        page.focus('#fileList li:nth-child(1) .fileItem')
        page.keyboard.press('Alt+ArrowRight')
        assert names(page) == ['b.pdf', 'a.pdf']
        page.click('[data-action=merge]')
        assert 'order shown' in page.inner_text('#fields')
        merged = run()
        assert [round(float(pg.mediabox.width)) for pg in PdfReader(merged.path()).pages] == [300, 300, 100]
        # Sorting puts them back in name order.
        page.select_option('#sortFiles', 'name')
        assert names(page) == ['a.pdf', 'b.pdf']

        # Adding keeps what is there and skips a file that is already in the set; × removes one.
        page.set_input_files('#addInput', [pdf('c.pdf', 1, 200), pdf('a.pdf', 1, 100)])
        page.wait_for_selector('#fileList li:nth-child(3)')
        assert names(page)[2] == 'c.pdf' and len(names(page)) in (3, 4)
        while len(names(page)) > 1:
            page.click('#fileList li:nth-child(1) .remove')
        assert page.locator('#fileList').count() == 0 and 'merge' not in offered(page)

        # Drop anywhere and paste: both add to the set.
        page.set_input_files('#quickInput', png('photo.png', (300, 200), 'red'))
        page.wait_for_selector('#quickPreview[data-file="photo.png"] canvas:not([hidden])')
        page.evaluate(CARRY, ['drop', 'dropped.png'])
        page.wait_for_selector('#fileList li:nth-child(2)')
        page.evaluate(CARRY, ['paste', 'image.png'])
        page.wait_for_selector('#fileList li:nth-child(3)')
        listed = names(page)
        assert listed[:2] == ['photo.png', 'dropped.png'] and listed[2].startswith('pasted-') and listed[2].endswith('.png')
        page.click('#quickClear')

        # One image: the result is shown with a before/after slider and its sizes.
        page.set_input_files('#quickInput', png('photo.png', (300, 200), 'red'))
        page.wait_for_selector('[data-action=grayscale]')
        page.click('[data-action=grayscale]')
        first = run()
        assert first.suggested_filename == 'photo.png'
        page.wait_for_selector('.resultView[data-kind=compare] img.after')
        assert 'Before' in page.text_content('#resultSizes') and 'After' in page.text_content('#resultSizes')

        # Keep working on the result: it becomes the input, and the trail leads back.
        page.click('#continue')
        page.wait_for_selector('#trail')
        assert 'Black and white' in page.inner_text('#trail') and page.locator('#resultCard').count() == 0
        page.click('[data-action=resize]')
        page.fill('#q-w', '150')
        page.fill('#q-h', '150')
        # Ctrl+Enter runs. Then, with automatic download off, nothing downloads until asked.
        with page.expect_download(timeout=20000) as out:
            page.keyboard.press('Control+Enter')
        page.wait_for_selector('#resultCard')
        image = Image.open(out.value.path())
        assert image.size == (150, 100) and image.convert('RGB').getpixel((10, 10))[0] == image.convert('RGB').getpixel((10, 10))[1]
        page.uncheck('#autoDownload')
        assert page.evaluate("localStorage.getItem('forkframe.autoDownload')") == '0'
        downloads = []
        page.on('download', downloads.append)
        page.keyboard.press('Control+Enter')
        page.wait_for_function("document.getElementById('quickStatus').textContent.startsWith('Done')")
        page.wait_for_timeout(500)
        assert not downloads
        with page.expect_download() as out:
            page.click('#resultDownload')
        assert out.value.suggested_filename == 'photo.webp'
        page.click('#trail button')
        page.wait_for_function("!document.getElementById('trail')")
        assert page.inner_text('#quickFiles').startswith('photo.png')

        # Recent remembers the action and its settings, never typed text; Use again picks them.
        stored = json.loads(page.evaluate("localStorage.getItem('forkframe.recent')"))
        assert stored[0]['actionId'] == 'resize' and stored[0]['values']['w'] == 150
        page.click('[data-action=watermark]')
        page.fill('#q-text', 'Secret Co')
        page.click('#quickRun')  # automatic download is still off
        page.wait_for_selector('#resultCard')
        stored = json.loads(page.evaluate("localStorage.getItem('forkframe.recent')"))
        assert stored[0]['actionId'] == 'watermark' and 'text' not in stored[0]['values']
        assert 'Secret' not in page.evaluate("localStorage.getItem('forkframe.recent')")
        page.locator('#recent .reuse').nth(1).click()
        page.wait_for_function("document.querySelector('[data-action=resize]').getAttribute('aria-pressed')==='true'")
        assert page.input_value('#q-w') == '150'

        # Finding an action by typing.
        page.fill('#actionFind', 'water')
        assert offered(page) == ['watermark']
        page.press('#actionFind', 'Enter')
        assert page.get_attribute('[data-action=watermark]', 'aria-pressed') == 'true'
        for w in [390, 1280]:
            page.set_viewport_size(dict(width=w, height=850))
            assert page.evaluate('document.documentElement.scrollWidth') <= w
        assert not errors, errors
        b.close()


def test_new_quick_actions():
    """Make a GIF from a video; pick, reorder and rotate PDF pages."""
    import subprocess
    import tempfile
    from pathlib import Path
    with tempfile.TemporaryDirectory() as root, live_server() as srv, sync_playwright() as p:
        clip = Path(root) / 'clip.mp4'
        subprocess.run(['ffmpeg', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=15', '-t', '3',
                        '-c:v', 'libx264', str(clip)], check=True)
        b = p.chromium.launch()
        page = b.new_page(viewport={'width': 1280, 'height': 900})
        page.set_default_timeout(15000)
        errors = []
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.goto(srv.url + '/start')

        page.set_input_files('#quickInput', str(clip))
        page.wait_for_selector('[data-action=gif]')
        page.click('[data-action=gif]')
        page.fill('#q-end', '2')
        page.select_option('#q-width', '320')
        with page.expect_download(timeout=30000) as out:
            page.click('#quickRun')
        assert out.value.suggested_filename == 'clip.gif'
        gif = Image.open(out.value.path())
        assert gif.format == 'GIF' and gif.size == (320, 180) and gif.n_frames > 10
        page.wait_for_selector('.resultView[data-kind=image] canvas')

        book = PdfWriter()
        for side in (100, 200, 300, 400):
            book.add_blank_page(side, side)
        data = io.BytesIO()
        book.write(data)
        page.set_input_files('#quickInput', dict(name='book.pdf', mimeType='application/pdf', buffer=data.getvalue()))
        page.wait_for_selector('[data-action=pages]')
        page.click('[data-action=pages]')
        page.fill('#q-keep', '3,1')
        page.select_option('#q-rotate', '90')
        with page.expect_download(timeout=20000) as out:
            page.click('#quickRun')
        pages = PdfReader(out.value.path()).pages
        assert [round(float(pg.mediabox.width)) for pg in pages] == [300, 100] and all(pg.rotation == 90 for pg in pages)
        # A page that does not exist is explained.
        page.fill('#q-keep', '7')
        page.click('#quickRun')
        page.wait_for_function("document.getElementById('quickStatus').textContent.includes('does not exist')")
        assert not errors, errors
        b.close()
