"""Editing a graph, saving it and exporting through the server engine."""
import io

from PIL import Image
from playwright.sync_api import sync_playwright

from support import NODES, RECIPE, SOURCE_WIDTH, live_server, png, preview, unzip


def test_editor():
    with live_server() as srv, sync_playwright() as p:
        browser = p.chromium.launch()
        page = browser.new_page(viewport={'width': 1440, 'height': 900})
        page.set_default_timeout(8000)
        errors = []
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.goto(srv.url)
        page.evaluate("localStorage.clear();localStorage.guideSeen='yes'")
        page.reload()
        assert page.locator('.node').count() == 5

        # Add, undo and redo.
        page.click('.entry[data-type="turn"]')
        page.click('#undo')
        assert page.locator('.node').count() == 5
        page.click('#redo')
        assert page.locator('.node').count() == 6

        # Connect ports; a loop is refused.
        page.drag_and_drop('#node5 .outlet', '#node4 .inlet')
        assert page.evaluate('forkframe.node(4).parent') == 5
        page.drag_and_drop('#node5 .outlet', '#node1 .inlet')
        assert page.evaluate('forkframe.node(1).parent') == 0
        assert 'loop' in page.inner_text('#status')
        page.click('#undo')
        assert page.evaluate('forkframe.node(4).parent') == 3

        page.click('#node5')
        page.click('.entry[data-type="mono"]')
        page.click('.entry[data-type="flip"]')
        page.click('#duplicate')
        page.click('#remove')
        page.click('#fileMenu')  # Save JSON is in the Workflow menu
        with page.expect_download() as saved:
            page.click('#save')
        rows = page.evaluate(RECIPE)
        assert [v['type'] for v in rows[0]] == ['size', 'turn', 'mono', 'flip', 'out']

        # Open the saved workflow over another template, then reload.
        page.select_option('#preset', 'Monochrome')
        page.set_input_files('#json', saved.value.path())
        page.wait_for_function(f'{NODES}===8')
        page.reload()
        assert page.evaluate(RECIPE) == rows

        # A PDF step on an image branch starts its own branch from the source.
        page.click('#node3')
        page.click('.entry[data-type="split"]')
        assert page.evaluate('forkframe.recipe().map(r=>r.map(v=>v.type).join(">"))')[-1] == 'split>archive'
        assert 'New branch' in page.inner_text('#status')
        page.click('#undo')

        # Export: the server runs the graph; outputs are folders in one ZIP.
        page.set_input_files('#files', png('red.png'))
        page.wait_for_function(f'{SOURCE_WIDTH}===120')
        with page.expect_download() as out:
            page.click('#run')
        files = unzip(out.value.path())
        assert sorted(files) == ['1/red.webp', '2/red.jpeg']
        a, b = Image.open(io.BytesIO(files['1/red.webp'])), Image.open(io.BytesIO(files['2/red.jpeg']))
        assert a.size == (1067, 1600) and b.size == (400, 400)
        rgb = a.convert('RGB').getpixel((5, 5))
        assert max(rgb) - min(rgb) < 4 and b.getpixel((5, 5))[0] > 240
        assert page.inner_text('#node1 .badge') == '✓ 1'

        # Search the library.
        page.select_option('#preset', 'Web essentials')
        page.click('#node2')
        page.keyboard.press('/')
        page.fill('#search', 'compress')
        assert set(page.locator('.entry').evaluate_all('(nodes)=>nodes.map(n=>n.dataset.type)')) == {'out', 'shrink'}
        page.keyboard.press('Escape')

        # Color steps: the preview in the browser matches what the server makes, transparency included.
        src = Image.new('RGBA', (16, 16), (80, 130, 165, 255))
        src.paste((0, 0, 0, 0), (0, 0, 8, 16))
        buf = io.BytesIO()
        src.save(buf, 'PNG')
        page.set_input_files('#files', dict(name='alpha.png', mimeType='image/png', buffer=buf.getvalue()))
        page.wait_for_function(f'{SOURCE_WIDTH}===16')
        page.click('#node2')
        page.select_option('#fmt', 'png')
        for t in ['bright', 'contrast', 'sat', 'invert', 'bg']:
            page.click('#node2')
            page.click(f'.entry[data-type="{t}"]')
            if t == 'bg':
                page.locator('#tint').evaluate("e=>{e.value='#117755';e.dispatchEvent(new Event('change'))}")
            elif t != 'invert':
                page.locator('#amount').press('ArrowRight')
                assert page.evaluate('forkframe.selected().amount') == 126
            page.click('#node2')
            web = preview(page)
            with page.expect_download() as out:
                page.click('#run')
            server = Image.open(io.BytesIO(unzip(out.value.path())['1/alpha.png'])).convert('RGBA')
            # The preview is at most 512 px; compare the same spots of both halves.
            assert web.width / web.height == server.width / server.height
            for fx, fy in [(0.75, 0.67), (0.08, 0.08)]:
                a = web.getpixel((int(fx * web.width), int(fy * web.height)))
                b = server.getpixel((int(fx * server.width), int(fy * server.height)))
                print(t, a, b)
                assert a[3] == b[3]
                if a[3]:
                    assert max(abs(i - j) for i, j in zip(a, b)) <= 4
        assert server.getpixel((100, 100)) == (17, 119, 85, 255)

        # Drag a node from the library onto a card.
        page.drag_and_drop('.entry[data-type="turn"]', '#node4')
        assert page.evaluate(f'{RECIPE}[1].at(-2).type') == 'turn'
        assert not errors, errors
        browser.close()
