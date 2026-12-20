"""GIF, AVIF, SVG and HEIC inputs plus GIF and AVIF outputs."""
from pathlib import Path
import io, json, urllib.request, zipfile
from PIL import Image
from pypdf import PdfReader
from playwright.sync_api import sync_playwright
from support import SOURCE_WIDTH, live_server
from forkframe.ops.images import render
from forkframe import engine
import tempfile



def test_formats():
    def encoded(fmt, size=(64, 48), color=(200, 30, 30, 255)):
        buf = io.BytesIO()
        Image.new('RGBA', size, color).save(buf, fmt)
        return buf.getvalue()

    def unzip(data):
        with zipfile.ZipFile(io.BytesIO(data) if isinstance(data, bytes) else data) as z:
            return {n: z.read(n) for n in z.namelist()}

    SVG = (b'<svg xmlns="http://www.w3.org/2000/svg" width="32" height="16">'
           b'<rect width="16" height="16" fill="#0000ff"/><rect x="16" width="16" height="16" fill="#00ff00"/></svg>')
    inputs = {'a.gif': encoded('GIF'), 'b.avif': encoded('AVIF'), 'c.heic': encoded('HEIF')}

    # Python API: new inputs and outputs.
    for name, data in inputs.items():
        for fmt in ('gif', 'avif', 'webp'):
            out = unzip(render(data, [{'fmt': fmt, 'q': 70, 'steps': [{'type': 'mono'}]}]))
            (key, value), = out.items()
            im = Image.open(io.BytesIO(value))
            assert key.endswith('.' + fmt) and im.format == fmt.upper() and im.size == (64, 48), (name, fmt)
    alpha = Image.new('RGBA', (20, 10), (255, 0, 0, 255))
    alpha.paste((0, 0, 0, 0), (0, 0, 10, 10))
    buf = io.BytesIO()
    alpha.save(buf, 'PNG')
    for fmt in ('gif', 'avif'):
        im = Image.open(io.BytesIO(unzip(render(buf.getvalue(), [{'fmt': fmt, 'q': 90, 'steps': []}])).popitem()[1])).convert('RGBA')
        assert im.getpixel((2, 5))[3] == 0 and im.getpixel((15, 5))[3] == 255, fmt

    # Image to PDF accepts the new formats.
    with tempfile.TemporaryDirectory() as tmp:
        for name, data in inputs.items():
            (Path(tmp) / name).write_bytes(data)
        g = {'version': 3, 'name': 'pdf', 'nodes': [{'id': 0, 'type': 'src', 'x': 0, 'y': 0}] + [
            {'id': i, 'type': t, 'parent': i - 1, 'x': 0, 'y': 0} for i, t in enumerate(['topdf', 'merge', 'archive'], 1)]}
        result = engine.run(g, {0: [(n, Path(tmp) / n) for n in inputs]}, Path(tmp) / 'run', single=True)
        assert len(PdfReader(result.path).pages) == 3

    with live_server() as srv, sync_playwright() as p:
        base = f'http://127.0.0.1:{srv.server_port}'

        def post(path, recipe, body):
            req = urllib.request.Request(base + path, data=body, method='POST', headers={'X-Recipe': json.dumps(recipe)})
            return urllib.request.urlopen(req)

        with post('/api/v1/convert', {'fmt': 'png', 'q': 100}, inputs['c.heic']) as res:
            assert res.headers['Content-Type'] == 'image/png'
            assert Image.open(io.BytesIO(res.read())).size == (64, 48)
        try:
            post('/api/v1/convert', {'fmt': 'png', 'q': 100, 'steps': []}, inputs['a.gif'])
            raise AssertionError('extra keys must be rejected')
        except urllib.error.HTTPError as e:
            assert e.code == 400

        browser = p.chromium.launch()
        page = browser.new_page(viewport={'width': 1440, 'height': 900})
        page.set_default_timeout(8000)
        errors = []
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.goto(base + '/')
        page.evaluate("localStorage.clear();localStorage.guideSeen='yes'")
        page.reload()
        files = [dict(name=n, mimeType={'gif': 'image/gif', 'avif': 'image/avif', 'heic': ''}[n.split('.')[1]], buffer=d)
                 for n, d in inputs.items()] + [dict(name='d.svg', mimeType='image/svg+xml', buffer=SVG)]
        page.set_input_files('#files', files)
        page.wait_for_function(f"forkframe.state.batches[''].files.length===4&&{SOURCE_WIDTH}===64")
        assert page.locator('#list button').all_inner_texts() == ['a.gif', 'b.avif', 'c.heic', 'd.svg']
        page.click('#list button >> nth=3')
        page.wait_for_function(f'{SOURCE_WIDTH}===2048')
        assert page.evaluate('[forkframe.source().width,forkframe.source().height]') == [2048, 1024]
        page.click('#node2')
        page.select_option('#fmt', 'avif')
        assert 'on the server' in page.inner_text('#hint')
        page.click('#node4')
        page.select_option('#fmt', 'gif')
        assert not page.locator('#quality').is_visible()
        with page.expect_download() as out:
            page.click('#run')
        result = unzip(out.value.path())
        assert sorted(result) == ['1/a.avif', '1/b.avif', '1/c.avif', '1/d.avif',
                                  '2/a.gif', '2/b.gif', '2/c.gif', '2/d.gif'], sorted(result)
        svg = Image.open(io.BytesIO(result['1/d.avif'])).convert('RGB')
        assert svg.size == (1600, 800), svg.size
        left, right = svg.getpixel((300, 400)), svg.getpixel((1300, 400))
        assert left[2] > 200 and left[1] < 60 and right[1] > 200 and right[2] < 60, (left, right)
        heic = Image.open(io.BytesIO(result['2/c.gif']))
        assert heic.format == 'GIF' and heic.size == (400, 400) and heic.convert('RGB').getpixel((200, 200))[0] > 180
        assert not errors, errors
        browser.close()
    print('Formats PASS')
