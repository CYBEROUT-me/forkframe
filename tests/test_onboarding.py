"""Templates from the home page, the guide and a first export with the sample."""
import io

from PIL import Image
from playwright.sync_api import sync_playwright

from support import SOURCE_WIDTH, live_server, png, unzip

NAMES = {'social': 'Social pack', 'web': 'Web essentials', 'video': 'Video assets', 'audio': 'Audio mix',
         'convert': 'Convert video', 'trim': 'Trim a clip', 'merge': 'Merge documents', 'split': 'Split a PDF',
         'book': 'Photo booklet', 'pages': 'PDF to images', 'table': 'Convert tables', 'text': 'Extract text',
         'privacy': 'Remove metadata', 'rename': 'Rename a batch', 'extract': 'Extract a ZIP', 'scans': 'Searchable scans',
         'redact': 'Redact personal data', 'faces': 'Hide faces', 'office': 'Office to PDF'}


def test_onboarding():
    with live_server() as srv, sync_playwright() as p:
        b = p.chromium.launch()
        page = b.new_page(viewport=dict(width=1440, height=900))
        errors = []
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.set_default_timeout(8000)
        page.goto(srv.url + '/')
        previous = page.evaluate('localStorage.forkframe2')
        for w in [390, 1440]:
            page.set_viewport_size(dict(width=w, height=900))
            page.goto(srv.url + '/start')
            assert page.evaluate('document.documentElement.scrollWidth') <= w
            page.click('#filters button:has-text("PDF")')
            assert page.locator('.recipe').count() == 4
            page.fill('#find', 'booklet')
            assert page.locator('.recipe').count() == 1
            page.fill('#find', '')
            page.click('#filters button:has-text("All")')
            assert page.locator('.recipe').count() == len(NAMES)

        for key in sorted(NAMES, key=lambda k: k == 'social'):
            page.goto(srv.url + '/start')
            page.click(f'a.recipe[href="/#start={key}"]')
            page.wait_for_selector('#guide')
            assert page.evaluate('forkframe.graph().name') == NAMES[key]
        # The last one, Social pack, exports the sample image through the guide.
        page.click('#guideNext')
        assert page.locator('#guideFormats button').count() == 3
        page.click('#guideFormats button:nth-child(2)')
        page.click('#guideNext')
        with page.expect_download() as result:
            page.click('#guideNext')
        files = unzip(result.value.path())
        assert sorted(files) == ['1/Orbit.jpeg', '2/Orbit.webp', '3/Orbit.png']
        assert [Image.open(io.BytesIO(files[n])).size for n in sorted(files)] == [(1080, 1350), (1080, 1920), (1080, 1080)]
        assert 'Done' in page.inner_text('#guideTitle')
        assert previous == page.evaluate('localStorage.forkframe2')

        page.set_input_files('#files', png('ad.png', (64, 32)))
        page.wait_for_function(f'{SOURCE_WIDTH}===64')
        assert 'Review' in page.inner_text('#guideTitle')
        page.click('#guideDismiss')
        page.click('#help')
        page.click('#guideNext')
        page.click('#guideNext')
        with page.expect_download() as out:
            page.click('#guideNext')
        files = unzip(out.value.path())
        assert all(Image.open(io.BytesIO(d)).convert('RGB').getpixel((10, 10))[0] > 240 for d in files.values())

        # A booklet from one image: a single PDF comes back as it is.
        page.goto(srv.url + '/#start=book')
        page.set_input_files('#files', png('ad.png', (64, 32)))
        page.wait_for_function(f'{SOURCE_WIDTH}===64')
        with page.expect_download() as out:
            page.click('#run')
        assert unzip(out.value.path()).keys() == {'merged.pdf'}
        assert not errors, errors
        b.close()
