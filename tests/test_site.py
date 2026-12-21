"""The static site (forkframe.app): workflows run in the browser and give what the server gives.

Needs the site build: npm --prefix frontend run build:site. The pages are served the way Cloudflare
serves them (home at /, editor at /editor, the headers of _headers), and each workflow runs twice:
in the editor of the site, and in the server's engine. Names must match; pixels must match exactly
for PNG and closely for lossy formats; files that are only copied or stripped must match byte for byte.
"""
import base64
import io
import json
import threading
import zipfile
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import pytest
from PIL import Image, ImageChops, ImageDraw, ImageStat
from playwright.sync_api import sync_playwright

from forkframe import engine
from support import ROOT

SITE = ROOT / 'frontend' / 'dist-site'
pytestmark = pytest.mark.skipif(not (SITE / 'index.html').is_file(), reason='Build the site first: npm --prefix frontend run build:site')
ROUTES = {'/': '/index.html', '/editor': '/editor.html', '/privacy': '/privacy.html', '/plans': '/plans.html'}
CLOUD = 'https://cloud.forkframe.app'


class FakeCloud:
    """Forkframe Cloud as the site sees it, answered inside the browser: who is signed in, and jobs."""

    def __init__(self, site, email=None):
        self.site, self.email, self.jobs = site, email, []
        self.feedback, self.mail_down, self.fail_jobs = [], False, False

    def __call__(self, route):
        request = route.request
        cors = {'Access-Control-Allow-Origin': self.site, 'Access-Control-Allow-Credentials': 'true',
                'Access-Control-Allow-Headers': 'Content-Type, X-Forkframe', 'Access-Control-Allow-Methods': 'GET, POST, DELETE',
                'Access-Control-Expose-Headers': 'Content-Disposition, Location'}
        path = request.url.removeprefix(CLOUD).split('?')[0]
        if request.method == 'OPTIONS':
            return route.fulfill(status=204, headers=cors)
        if path == '/workspace/session':
            return route.fulfill(json={'email': self.email, 'organization': False, 'role': None, 'password': True}, headers=cors)
        if path == '/workspace/cloud':
            return route.fulfill(json={'plan': 'free', 'verified': True, 'left': 19.5, 'allowance': 20}, headers=cors)
        if path == '/api/v2/jobs' and request.method == 'POST':
            self.jobs.append(request)
            if self.fail_jobs:
                return route.fulfill(status=202, headers=cors, json={'id': 'j1', 'url': '/api/v2/jobs/j1', 'status': 'failed', 'progress': {},
                                                                   'error': 'Face detector crashed on photo.jpg'})
            return route.fulfill(status=202, headers=cors, json={'id': 'j1', 'url': '/api/v2/jobs/j1', 'status': 'done', 'progress': {},
                                                               'result': {'name': 'photo.jpg', 'count': 1, 'report': {}}})
        if path == '/feedback' and request.method == 'POST':
            self.feedback.append(json.loads(request.post_data))
            if self.mail_down:
                return route.fulfill(status=503, headers=cors, json={'error': 'Feedback cannot be sent right now. Email us at support@forkframe.app instead.'})
            return route.fulfill(headers=cors, json={'ok': True})
        if path == '/api/v2/jobs/j1/result':
            return route.fulfill(body=FILES['photo.jpg'], headers={**cors, 'Content-Type': 'image/jpeg'})
        if path == '/api/v2/jobs/j1':
            return route.fulfill(status=204, headers=cors)
        return route.fulfill(status=404, headers=cors, json={'error': 'not here'})


def site_headers():
    """The headers _headers gives every page."""
    lines = (SITE / '_headers').read_text().split('\n')
    block = lines[lines.index('/*') + 1:lines.index('', lines.index('/*'))]
    return dict(line.strip().split(': ', 1) for line in block)


class Handler(SimpleHTTPRequestHandler):
    headers_all = {}

    def translate_path(self, path):
        clean = path.split('?')[0].split('#')[0]
        # Like Cloudflare's auto-trailing-slash: /merge-pdf is merge-pdf.html.
        if clean not in ROUTES and clean != '/' and '.' not in clean.rsplit('/', 1)[-1]:
            return super().translate_path(clean + '.html')
        return super().translate_path(ROUTES.get(clean, path))

    def end_headers(self):
        for k, v in self.headers_all.items():
            self.send_header(k, v)
        super().end_headers()

    def log_message(self, *args):
        pass


@pytest.fixture(scope='module')
def site():
    Handler.headers_all = site_headers()
    Handler.extensions_map = {**Handler.extensions_map, '.wasm': 'application/wasm', '.js': 'text/javascript'}
    server = ThreadingHTTPServer(('127.0.0.1', 0), partial(Handler, directory=str(SITE)))
    threading.Thread(target=server.serve_forever, daemon=True).start()
    yield f'http://127.0.0.1:{server.server_port}'
    server.shutdown()


# ---------- Inputs ----------

def jpeg_photo():
    """A sideways photo: EXIF says turn it upright; camera and software tags to strip."""
    im = Image.new('RGB', (480, 300), '#f6e9d5')
    d = ImageDraw.Draw(im)
    for i in range(0, 480, 16):
        d.line([(i, 0), (480 - i, 300)], fill=(30 + i % 200, 60, 140), width=3)
    d.ellipse([150, 60, 330, 240], fill='#ff5923')
    exif = Image.Exif()
    exif[0x0112] = 6
    exif[0x010f] = 'TestCam'
    buf = io.BytesIO()
    im.save(buf, 'JPEG', quality=90, exif=exif.tobytes())
    return buf.getvalue()


def png_half():
    """Half-transparent shapes over a clear background."""
    im = Image.new('RGBA', (200, 140), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    d.ellipse([10, 10, 190, 130], fill=(40, 120, 200, 128))
    d.rectangle([60, 40, 140, 100], fill=(230, 80, 30, 255))
    buf = io.BytesIO()
    im.save(buf, 'PNG')
    return buf.getvalue()


def bundle():
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, 'w') as z:
        z.writestr('inner/pic.png', png_half())
        z.writestr('notes.txt', 'plain words ' * 40)
    return buf.getvalue()


def pdf(pages, title):
    """A PDF written by hand: Helvetica text and filled shapes on each page, content left uncompressed
    (for Shrink), a title and XMP metadata (for metadata removal). pages: (width, height, rotate, words)."""
    xmp = b'<x:xmpmeta xmlns:x="adobe:ns:meta/"><dc:creator>Someone</dc:creator></x:xmpmeta>'
    objects = [
        b'<< /Type /Catalog /Pages 2 0 R /Metadata 4 0 R >>',
        b'<< /Type /Pages /Kids [%s] /Count %d >>' % (b' '.join(b'%d 0 R' % (5 + 2 * i) for i in range(len(pages))), len(pages)),
        b'<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
        b'<< /Type /Metadata /Subtype /XML /Length %d >>\nstream\n%s\nendstream' % (len(xmp), xmp),
    ]
    for i, (w, h, rotate, words) in enumerate(pages):
        content = (b'0.95 0.35 0.14 rg 30 30 %d %d re f 0.1 0.3 0.6 rg 60 %d 120 60 re f '
                   b'BT /F1 22 Tf 0 0 0 rg 40 %d Td (%s) Tj ET' % (w // 3, h // 4, h // 2, h - 60, words.encode()))
        objects.append(b'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 %d %d] /Rotate %d /Resources << /Font << /F1 3 0 R >> >> /Contents %d 0 R >>' % (w, h, rotate, 6 + 2 * i))
        objects.append(b'<< /Length %d >>\nstream\n%s\nendstream' % (len(content), content))
    info = len(objects) + 1
    objects.append(b'<< /Title (%s) /Author (Someone) /Producer (Hand) >>' % title.encode())
    out, offsets = bytearray(b'%PDF-1.7\n'), []
    for n, body in enumerate(objects, 1):
        offsets.append(len(out))
        out += b'%d 0 obj\n%s\nendobj\n' % (n, body)
    xref = len(out)
    out += b'xref\n0 %d\n0000000000 65535 f \n' % (len(objects) + 1) + b''.join(b'%010d 00000 n \n' % o for o in offsets)
    out += b'trailer\n<< /Size %d /Root 1 0 R /Info %d 0 R >>\nstartxref\n%d\n%%%%EOF\n' % (len(objects) + 1, info, xref)
    return bytes(out)


FILES = {
    'photo.jpg': jpeg_photo(), 'half.png': png_half(), 'notes.txt': b'plain words\n' * 30, 'bundle.zip': bundle(),
    'doc.pdf': pdf([(420, 595, 0, 'First page'), (595, 420, 0, 'Second, wide'), (420, 595, 90, 'Third, turned')], 'Quarterly notes'),
    'one.pdf': pdf([(300, 300, 0, 'Square')], 'One'),
}


def graph(*chains):
    """A workflow from chains of (type, settings) under source 0; a chain may start with ('@', parent index)."""
    nodes = [{'id': 0, 'type': 'src', 'x': 0, 'y': 0}]
    for chain in chains:
        parent = 0
        for kind, settings in chain:
            if kind == '@':
                parent = settings
                continue
            node = {'id': len(nodes), 'type': kind, 'parent': parent, 'x': 0, 'y': 0, **settings}
            nodes.append(node)
            parent = node['id']
    return {'version': 3, 'name': 'Site test', 'nodes': nodes}


CASES = {
    'resize-contain': (graph([('size', dict(w=160, h=160, fit='contain')), ('out', dict(fmt='png', q=90))]), ['photo.jpg', 'half.png']),
    'resize-cover': (graph([('size', dict(w=90, h=120, fit='cover')), ('out', dict(fmt='png', q=90))]), ['photo.jpg', 'half.png']),
    'geometry': (graph([('crop', dict(left=10, top=5, w=70, h=80)), ('turn', {}), ('flip', {}), ('mono', {}), ('out', dict(fmt='png', q=90))]), ['photo.jpg', 'half.png']),
    'levels': (graph([('bright', dict(amount=140)), ('contrast', dict(amount=70)), ('sat', dict(amount=160)), ('invert', {}), ('out', dict(fmt='png', q=90))]), ['photo.jpg', 'half.png']),
    'effects': (graph([('blur', dict(radius=4)), ('sharpen', dict(amount=120)), ('bg', dict(color='#336699')), ('out', dict(fmt='png', q=90))]), ['photo.jpg', 'half.png']),
    'jpeg': (graph([('size', dict(w=200, h=200, fit='contain')), ('out', dict(fmt='jpeg', q=88))]), ['photo.jpg', 'half.png']),
    'webp': (graph([('size', dict(w=200, h=200, fit='contain')), ('out', dict(fmt='webp', q=85))]), ['photo.jpg', 'half.png']),
    'gif': (graph([('size', dict(w=120, h=120, fit='contain')), ('out', dict(fmt='gif', q=90))]), ['photo.jpg', 'half.png']),
    'watermark': (graph([('watermark', dict(text='© Forkframe', size=8, opacity=60, color='#ffffff', pos='br')), ('out', dict(fmt='png', q=90))]), ['photo.jpg']),
    'gate-two-outputs': (graph(
        [('gate', dict(rule='portrait', limit=1000)), ('size', dict(w=64, h=64, fit='cover', lane='if')), ('out', dict(fmt='png', q=90))],
        [('@', 1), ('archive', dict(lane='else'))],
    ), ['photo.jpg', 'half.png', 'notes.txt']),
    'strip': (graph([('strip', {}), ('archive', {})]), ['photo.jpg', 'half.png']),
    'organize': (graph([('filter', dict(extensions='png, txt', contains='')), ('sort', dict(order='Name', reverse=True)), ('rename', dict(pattern='{n}-{name}')), ('archive', {})]), ['photo.jpg', 'half.png', 'notes.txt']),
    'unpack': (graph([('unpack', {}), ('turn', {}), ('archive', {})]), ['bundle.zip']),
    'pdf-merge': (graph([('merge', {}), ('archive', {})]), ['doc.pdf', 'one.pdf']),
    'pdf-split': (graph([('split', {}), ('archive', {})]), ['doc.pdf']),
    'pdf-pages': (graph([('pages', dict(keep='3, 1-2, 2', rotate=90)), ('archive', {})]), ['doc.pdf']),
    'pdf-shrink': (graph([('shrink', {}), ('archive', {})]), ['doc.pdf']),
    'pdf-strip': (graph([('strip', {}), ('archive', {})]), ['doc.pdf', 'photo.jpg']),
    'images-to-pdf': (graph([('turn', {}), ('topdf', {}), ('archive', {})]), ['photo.jpg', 'half.png']),
    'pdf-to-images': (graph([('pdfimg', dict(dpi=60, pages='1, 3-9')), ('size', dict(w=200, h=200, fit='contain')), ('out', dict(fmt='png', q=90))]), ['doc.pdf']),
}
# The lossy and drawn cases: the largest per-channel mean difference allowed. Pages are drawn by
# pdf.js in the browser and PDFium on the server, which smooth edges a little differently.
CLOSE = {'jpeg': 4, 'webp': 3, 'gif': 6, 'watermark': 1.5, 'pdf-to-images': 3, 'images-to-pdf': 4}


def pdf_pictures(data):
    """Each page of a PDF drawn by PDFium at 50 dpi."""
    import pypdfium2 as pdfium
    doc = pdfium.PdfDocument(data)
    try:
        return [doc[i].render(scale=50 / 72).to_pil().convert('RGB') for i in range(len(doc))]
    finally:
        doc.close()


def compare_pdf(case, name, ours, theirs):
    """Same pages, same size and turn, same words, the same picture; and what the step is for."""
    from pypdf import PdfReader
    a, b = PdfReader(io.BytesIO(ours)), PdfReader(io.BytesIO(theirs))
    assert len(a.pages) == len(b.pages), f'{case}: {name} has {len(a.pages)} pages, the server made {len(b.pages)}'
    for i, (p, q) in enumerate(zip(a.pages, b.pages), 1):
        assert (p.rotation, [float(x) for x in p.mediabox]) == (q.rotation, [float(x) for x in q.mediabox]), f'{case}: {name} page {i} size or turn differs'
        assert p.extract_text() == q.extract_text(), f'{case}: {name} page {i} words differ'
    for i, (x, y) in enumerate(zip(pdf_pictures(ours), pdf_pictures(theirs)), 1):
        assert x.size == y.size, f'{case}: {name} page {i} draws at {x.size}, the server at {y.size}'
        mean = max(ImageStat.Stat(ImageChops.difference(x, y)).mean)
        assert mean <= CLOSE.get(case, 0.5), f'{case}: {name} page {i} looks different ({mean:.2f})'
    if case == 'pdf-strip':
        assert not a.metadata and '/Metadata' not in a.trailer['/Root'], f'{case}: {name} keeps metadata'
    if case == 'pdf-shrink':
        assert all('/Filter' in p['/Contents'].get_object() for p in a.pages), f'{case}: {name} has uncompressed pages'


def server_result(tmp_path, g, names):
    folder = tmp_path / 'in'
    folder.mkdir(parents=True, exist_ok=True)
    for name in names:
        (folder / name).write_bytes(FILES[name])
    result = engine.run(g, {0: [(name, folder / name) for name in names]}, tmp_path / 'run')
    with zipfile.ZipFile(result.path) as z:
        return {name: z.read(name) for name in z.namelist()}


def browser_result(page, base, g, names, downloads):
    files = [{'name': n, 'b64': base64.b64encode(FILES[n]).decode()} for n in names]
    page.goto(base + '/editor')
    page.evaluate("""async ([graph, files]) => {
        const list = files.map((f) => ({ name: f.name, type: '', lastModified: 0, data: Uint8Array.from(atob(f.b64), (c) => c.charCodeAt(0)).buffer }));
        const db = await new Promise((ok, no) => { const r = indexedDB.open('forkframe', 1); r.onupgradeneeded = () => r.result.createObjectStore('handoff'); r.onsuccess = () => ok(r.result); r.onerror = no; });
        await new Promise((ok, no) => { const tx = db.transaction('handoff', 'readwrite'); tx.objectStore('handoff').put({ graph, files: list }, 'next'); tx.oncomplete = ok; tx.onerror = no; });
        db.close();
    }""", [g, files])
    page.goto(base + '/editor#handoff')
    page.get_by_text('· Ready').first.wait_for()
    with page.expect_download() as saved:
        page.click('#run')
    path = saved.value.path()
    downloads.append(saved.value.suggested_filename)
    data = Path(path).read_bytes()
    if not data.startswith(b'PK'):
        return {saved.value.suggested_filename: data}
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        return {name: z.read(name) for name in z.namelist()}


def compare(case, name, ours, theirs):
    if name.lower().endswith('.pdf'):
        return compare_pdf(case, name, ours, theirs)
    if not name.lower().endswith(('.png', '.jpg', '.jpeg', '.webp', '.gif')):
        assert ours == theirs, f'{case}: {name} differs'
        return
    a = Image.open(io.BytesIO(ours)).convert('RGBA')
    b = Image.open(io.BytesIO(theirs)).convert('RGBA')
    assert a.size == b.size, f'{case}: {name} is {a.size}, the server made {b.size}'
    if case in CLOSE or not name.lower().endswith('.png'):
        # Lossy formats: compare what shows. Colors under fully clear pixels are the encoder's business.
        gray = Image.new('RGBA', a.size, (128, 128, 128, 255))
        a, b = Image.alpha_composite(gray, a), Image.alpha_composite(gray, b)
    diff = ImageChops.difference(a, b)
    mean = max(ImageStat.Stat(diff).mean)
    if case in CLOSE or not name.lower().endswith('.png'):
        assert mean <= CLOSE.get(case, 2.5), f'{case}: {name} differs on average by {mean:.2f}'
    else:
        assert diff.getbbox() is None, f'{case}: {name} differs by up to {max(e[1] for e in diff.getextrema())} in {diff.getbbox()}'


@pytest.mark.parametrize('engine_name', ['chromium', 'webkit', 'firefox'])
def test_site_runs_workflows_like_the_server(site, tmp_path, engine_name):
    errors, downloads = [], []
    with sync_playwright() as p:
        kind = getattr(p, engine_name)
        if not Path(kind.executable_path).exists():
            pytest.skip(f'uv run playwright install {engine_name}')
        browser = kind.launch()
        page = browser.new_page(accept_downloads=True)
        page.set_default_timeout(20000)
        # A browser notice while the editor's canvas settles, not an error of the page.
        page.on('pageerror', lambda e: 'ResizeObserver loop' not in str(e) and errors.append(str(e)))
        page.on('console', lambda m: m.type == 'error' and errors.append(m.text))
        page.set_default_timeout(30000)
        failures, compared = [], []
        for case, (g, names) in CASES.items():
            theirs = server_result(tmp_path / case, g, names)
            ours = browser_result(page, site, g, names, downloads)
            try:
                assert sorted(ours) == sorted(theirs), f'{case}: files {sorted(ours)} != {sorted(theirs)}'
                for name in theirs:
                    compare(case, name, ours[name], theirs[name])
                    compared.append(case + ':' + name)
            except AssertionError as e:
                failures.append(engine_name + ' ' + str(e).split('\n')[0])
        browser.close()
    assert not failures, '\n'.join(failures)
    assert not errors, errors
    print(len(compared), 'files compared:', ' '.join(compared))
    assert len(compared) == 37


def test_site_marks_what_runs_in_cloud(site):
    with sync_playwright() as p:
        browser = p.chromium.launch()
        page = browser.new_page()
        page.set_default_timeout(10000)
        errors = []
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.on('console', lambda m: m.type == 'error' and errors.append(m.text))
        page.route(CLOUD + '/**', FakeCloud(site))
        page.goto(site + '/')
        assert page.locator('footer').inner_text().startswith('Runs in your browser')
        page.set_input_files('#quickInput', [dict(name='photo.jpg', mimeType='image/jpeg', buffer=FILES['photo.jpg'])])
        page.wait_for_selector('.action[data-action]')
        # Hiding faces runs in Cloud; converting and making a PDF run in the browser.
        assert page.locator('.action[data-action="faces"] .where').inner_text() == 'Cloud'
        assert page.locator('.action[data-action="convert-image"] .where').count() == 0
        assert page.locator('.action[data-action="to-pdf"] .where').count() == 0
        page.click('.action[data-action="convert-image"]')
        assert page.locator('#q-fmt option[value="avif"]').count() == 0
        page.click('.action[data-action="faces"]')
        page.get_by_text('Sign in or create a free account').wait_for()
        assert page.locator('#serverOnly a').get_attribute('href') == CLOUD + '/dashboard'
        assert page.locator('#quickRun').count() == 1
        page.goto(site + '/editor')
        assert page.locator('.entry[data-type="ocr"] .where').inner_text() == 'Cloud'
        assert page.locator('.entry[data-type="size"] .where').count() == 0
        assert page.locator('#signin').get_attribute('href').startswith(CLOUD + '/dashboard?next=')
        page.goto(site + '/privacy')
        assert 'never uploaded' in page.inner_text('main') and 'deleted' in page.inner_text('main')
        assert page.locator('main a[href="mailto:support@forkframe.app"]').count() == 1
        page.goto(site + '/plans')
        assert '$12' in page.inner_text('main')
        assert {'/terms', '/refunds', '/privacy'} <= set(page.eval_on_selector_all('main a', 'as => as.map(a => a.getAttribute("href"))'))
        page.goto(site + '/')
        assert page.locator('footer a[href="/terms"]').count() == 1 and page.locator('footer a[href="/refunds"]').count() == 1
        browser.close()
    assert not errors, errors


def sitemap_paths():
    xml = (SITE / 'sitemap.xml').read_text()
    return [loc.split('</loc>')[0].removeprefix('https://forkframe.app') for loc in xml.split('<loc>')[1:]]


def test_site_is_ready_for_search_engines(site):
    """Every page in the sitemap has its own title, description, address, preview image and heading."""
    paths = sitemap_paths()
    assert {'/', '/tools', '/merge-pdf', '/compress-pdf', '/resize-images', '/mp4-to-mp3', '/plans', '/privacy', '/editor'} <= set(paths)
    assert 'Sitemap: https://forkframe.app/sitemap.xml' in (SITE / 'robots.txt').read_text()
    for name in ['favicon.ico', 'favicon.svg', 'apple-touch-icon.png', 'icon-192.png', 'icon-512.png', 'og.png']:
        assert (SITE / name).stat().st_size > 200, name
    assert json.loads((SITE / 'site.webmanifest').read_text())['icons']
    assert 'interest-cohort' not in (SITE / '_headers').read_text()
    # Cloudflare Web Analytics counts visits; the privacy notice says so.
    policy = site_headers()['Content-Security-Policy']
    assert 'https://static.cloudflareinsights.com' in policy and 'https://cloudflareinsights.com' in policy
    assert 'Cloudflare Web Analytics' in (SITE / 'privacy.html').read_text()
    titles, descriptions = set(), set()
    with sync_playwright() as p:
        browser = p.chromium.launch()
        page = browser.new_page()
        page.set_default_timeout(10000)
        errors = []
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.on('console', lambda m: m.type == 'error' and errors.append(m.text))
        for path in paths:
            page.goto(site + path)
            title, description = page.title(), page.get_attribute('meta[name="description"]', 'content')
            assert title not in titles and description not in descriptions, path
            titles.add(title); descriptions.add(description)
            assert 40 <= len(description) <= 170, (path, len(description))
            assert page.get_attribute('link[rel="canonical"]', 'href') == 'https://forkframe.app' + path
            assert page.get_attribute('meta[property="og:image"]', 'content') == 'https://forkframe.app/og.png'
            assert page.locator('link[rel="icon"]').count() == 2
            for block in page.eval_on_selector_all('script[type="application/ld+json"]', 'ss => ss.map(s => s.textContent)'):
                assert json.loads(block)['@graph']
            if path != '/editor':
                assert page.locator('h1').count() == 1, path
        # A task page names its task and links to related ones, in the HTML itself.
        html = (SITE / 'merge-pdf.html').read_text()
        assert 'How to merge PDF files' in html and 'href="/split-pdf"' in html and '"FAQPage"' in html
        page.goto(site + '/')
        assert page.locator('#guide a[href="/compress-pdf"]').count() == 1
        assert page.locator('footer a[href="/tools"]').count() == 1
        browser.close()
    assert not errors, errors


def test_site_task_pages_choose_their_action(site):
    with sync_playwright() as p:
        browser = p.chromium.launch()
        page = browser.new_page()
        page.set_default_timeout(10000)
        errors = []
        page.on('pageerror', lambda e: errors.append(str(e)))
        pdfs = [dict(name=n, mimeType='application/pdf', buffer=FILES[n]) for n in ['doc.pdf', 'one.pdf']]
        page.goto(site + '/merge-pdf')
        assert page.inner_text('h1') == 'Merge PDF files'
        assert page.inner_text('#drop b') == 'Drop the PDF files to merge'
        assert page.locator('#library').count() == 0
        page.set_input_files('#quickInput', pdfs)
        page.wait_for_selector('.action[data-action="merge"][aria-pressed="true"]')
        # One PDF cannot be merged: another action is chosen, and the page says why.
        page.goto(site + '/merge-pdf')
        page.set_input_files('#quickInput', pdfs[:1])
        page.wait_for_selector('.action[data-action][aria-pressed="true"]')
        assert 'does not fit these files' in page.inner_text('#quickStatus')
        # Settings come with the action: PDF to PNG chooses PNG.
        page.goto(site + '/pdf-to-png')
        page.set_input_files('#quickInput', pdfs[:1])
        page.wait_for_selector('.action[data-action="pdf-images"][aria-pressed="true"]')
        assert page.input_value('#q-fmt') == 'png'
        # The home page keeps its own heading and choice.
        page.goto(site + '/')
        assert 'quiet workbench' in page.inner_text('h1')
        assert page.locator('#library').count() == 1
        browser.close()
    assert not errors, errors


def test_site_sends_cloud_steps_to_cloud_only(site):
    """A workflow with a Cloud step goes to Cloud with the sign-in cookie; one without never calls it."""
    with sync_playwright() as p:
        browser = p.chromium.launch()
        page = browser.new_page(accept_downloads=True)
        page.set_default_timeout(15000)
        cloud = FakeCloud(site, email='maker@example.test')
        page.route(CLOUD + '/**', cloud)
        g = graph([('faces', dict(style='blur')), ('out', dict(fmt='jpeg', q=90))])
        ours = browser_result(page, site, g, ['photo.jpg'], [])
        assert list(ours) == ['photo.jpg'] and len(cloud.jobs) == 1
        job = cloud.jobs[0]
        assert job.headers['origin'] == site
        assert b'name="graph"' in job.post_data_buffer and b'"faces"' in job.post_data_buffer
        browser_result(page, site, CASES['resize-contain'][0], ['photo.jpg'], [])
        assert len(cloud.jobs) == 1
        browser.close()


def forkframe_files(page):
    return page.evaluate("forkframe.state.batches[''].files.map(f => [f.name, f.type])")


def test_site_says_where_steps_run(site):
    """Copy follows where a workflow runs; Pricing is in the nav; templates bring their own sample."""
    with sync_playwright() as p:
        browser = p.chromium.launch()
        page = browser.new_page()
        page.set_default_timeout(10000)
        page.route(CLOUD + '/**', FakeCloud(site))
        page.goto(site + '/')
        assert page.locator('#pricing').get_attribute('href') == '/plans'
        page.goto(site + '/editor')
        page.wait_for_selector('#node0')
        assert page.locator('#pricing').get_attribute('href') == '/plans'
        assert page.inner_text('#local') == 'Sample · Processed in your browser'
        assert page.get_attribute('#fileMenu', 'aria-label') == 'Workflow'
        page.locator('.node:has(.title:text-is("Encode"))').first.click()
        assert 'in your browser' in page.inner_text('#hint') and 'server' not in page.inner_text('#hint')
        # Convert video takes video: its sample is a clip, and the run goes to Cloud.
        page.goto(site + '/plans')
        page.goto(site + '/editor#start=convert')
        page.wait_for_selector('#guideNext')
        assert page.inner_text('#node0').endswith('Sample · Clip.mp4') and page.inner_text('#guideNext') == 'Use the sample'
        page.click('#guideNext')
        page.wait_for_function("() => forkframe.source().name === 'Clip.mp4' && forkframe.source().media === 'video'")
        assert forkframe_files(page) == [['Clip.mp4', 'video/mp4']]
        assert page.inner_text('#local') == 'Processed in Forkframe Cloud'
        for path in ('/privacy', '/plans', '/tools'):
            page.goto(site + path)
            assert page.locator('nav a[href="/plans"]').count() == (path != '/plans'), path
        # Phones get a note that the editor wants a larger screen, until it is dismissed.
        phone = browser.new_page(viewport={'width': 375, 'height': 760})
        phone.goto(site + '/editor')
        phone.click('#narrowHint button')
        assert phone.locator('#narrowHint').count() == 0
        phone.reload()
        phone.wait_for_selector('#node0')
        assert phone.locator('#narrowHint').count() == 0
        assert phone.evaluate('document.documentElement.scrollWidth') <= 375
        browser.close()


def test_site_feedback_page_and_mac_teaser(site):
    """The Mac teaser on the home page, the feedback form, and "Report this" next to a failed run."""
    assert '/feedback' in sitemap_paths()
    connect = [p for p in site_headers()['Content-Security-Policy'].split('; ') if p.startswith('connect-src')][0]
    assert CLOUD in connect.split()
    assert 'id="feedback"' in (SITE / 'privacy.html').read_text()
    assert 'href="/feedback?topic=mac"' in (SITE / 'plans.html').read_text()
    with sync_playwright() as p:
        browser = p.chromium.launch()
        context = browser.new_context()
        page = context.new_page()
        page.set_default_timeout(10000)
        errors = []
        page.on('pageerror', lambda e: errors.append(str(e)))
        cloud = FakeCloud(site, email='maker@example.test')
        context.route(CLOUD + '/**', cloud)
        page.goto(site + '/')
        assert 'planned, not promised' in page.inner_text('#mac')
        assert page.get_attribute('#macVote', 'href') == '/feedback?topic=mac'
        assert page.locator('footer a[href="/feedback"]').count() == 1
        page.goto(site + '/merge-pdf')
        assert page.locator('#mac').count() == 0 and page.locator('footer a[href="/feedback"]').count() == 1

        # A vote for the Mac app: no details, no cookies needed.
        page.goto(site + '/feedback?topic=mac')
        assert page.is_checked('input[name=topic][value=mac]') and page.is_visible('#macHint')
        page.fill('#fb-message', 'short')
        page.click('#fb-send')
        assert 'at least 10' in page.inner_text('[role=alert]') and not cloud.feedback
        page.fill('#fb-message', 'I would use a Mac app for video every week.')
        page.click('#fb-send')
        page.wait_for_selector('#fb-thanks')
        assert cloud.feedback[-1] == {'topic': 'mac', 'message': 'I would use a Mac app for video every week.', 'website': ''}

        # A bug: the technical details are shown before they are sent, and can be left out.
        page.goto(site + '/feedback?topic=bug')
        assert page.is_checked('#fb-tech')
        page.click('.fb-details summary')
        assert 'Browser: ' in page.inner_text('#fb-preview') and 'Screen: ' in page.inner_text('#fb-preview')
        page.fill('#fb-message', 'The preview stays blank for my TIFF files.')
        page.fill('#fb-email', 'maker@example.test')
        page.click('#fb-send')
        page.wait_for_selector('#fb-thanks')
        sent = cloud.feedback[-1]
        assert sent['email'] == 'maker@example.test' and set(sent['details']) == {'browser', 'screen'}

        # Mail is down: the same words go to the person's mail app.
        cloud.mail_down = True
        page.goto(site + '/feedback?topic=idea')
        page.fill('#fb-message', 'Please add a batch watermark position.')
        page.click('#fb-send')
        href = page.get_attribute('#fb-mailto', 'href')
        assert href.startswith('mailto:support@forkframe.app?subject=') and 'watermark' in href
        cloud.mail_down = False

        # A failed Cloud run on the home page: "Report this" opens the form with the error, not in the address.
        cloud.fail_jobs = True
        page.goto(site + '/')
        page.set_input_files('#quickInput', [dict(name='photo.jpg', mimeType='image/jpeg', buffer=FILES['photo.jpg'])])
        page.click('.action[data-action="faces"]')
        page.click('#quickRun')
        page.wait_for_selector('#quickReport')
        assert page.get_attribute('#quickReport', 'href') == '/feedback?topic=bug'
        with context.expect_page() as opened:
            page.click('#quickReport')
        form = opened.value
        form.wait_for_selector('#feedbackForm')
        assert 'Face detector crashed on photo.jpg' in form.input_value('#fb-message')
        assert 'crashed' not in form.url and form.is_checked('input[name=topic][value=bug]')
        form.click('.fb-details summary')
        assert 'Page: /' in form.inner_text('#fb-preview')
        form.close()

        # The same in the editor: the failed export's status bar offers it.
        g = graph([('faces', dict(style='blur')), ('out', dict(fmt='jpeg', q=90))])
        files = [{'name': 'photo.jpg', 'b64': base64.b64encode(FILES['photo.jpg']).decode()}]
        page.goto(site + '/editor')
        page.evaluate("""async ([graph, files]) => {
            const list = files.map((f) => ({ name: f.name, type: '', lastModified: 0, data: Uint8Array.from(atob(f.b64), (c) => c.charCodeAt(0)).buffer }));
            const db = await new Promise((ok, no) => { const r = indexedDB.open('forkframe', 1); r.onupgradeneeded = () => r.result.createObjectStore('handoff'); r.onsuccess = () => ok(r.result); r.onerror = no; });
            await new Promise((ok, no) => { const tx = db.transaction('handoff', 'readwrite'); tx.objectStore('handoff').put({ graph, files: list }, 'next'); tx.oncomplete = ok; tx.onerror = no; });
            db.close();
        }""", [g, files])
        page.goto(site + '/editor#handoff')
        page.get_by_text('· Ready').first.wait_for()
        assert page.get_attribute('#feedbackLink', 'href') == '/feedback'
        page.click('#run')
        page.wait_for_selector('#report')
        assert 'Face detector crashed' in page.inner_text('#status')
        browser.close()
    assert not errors, errors
