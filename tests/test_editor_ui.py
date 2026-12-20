"""The editor's toolbar, template gallery, command palette, shortcuts and export results."""
from playwright.sync_api import sync_playwright

from support import NODES, live_server, png


def test_toolbar_gallery_palette_results():
    with live_server() as srv, sync_playwright() as p:
        browser = p.chromium.launch()
        page = browser.new_page(viewport={'width': 1200, 'height': 800})
        page.set_default_timeout(8000)
        errors = []
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.goto(srv.url)
        page.evaluate("localStorage.clear();localStorage.guideSeen='yes'")
        page.reload()
        page.wait_for_selector('.node')

        # One toolbar row at 1200 px, Export at the right end and fully visible.
        bar = page.locator('.toolbar').bounding_box()
        run = page.locator('#run').bounding_box()
        assert bar['height'] < 64 and run['x'] + run['width'] <= 1200
        # No dimmed overlay or fade while the editor loads.
        assert page.evaluate("getComputedStyle(document.getElementById('root')).opacity") == '1'
        # The overview map is off until asked for.
        assert page.locator('.react-flow__minimap').count() == 0
        page.click('#map')
        assert page.locator('.react-flow__minimap').count() == 1
        page.click('#map')

        # File actions live in the Workflow menu; Templates opens the gallery with every template.
        assert not page.locator('#save').is_visible()
        page.click('#fileMenu')
        assert page.locator('#save').is_visible() and page.locator('#open').is_visible()
        page.click('#templates')
        ids = page.locator('.template').evaluate_all('(n)=>n.map(e=>e.dataset.template)')
        for id in ['social', 'web', 'video', 'convert', 'trim', 'audio', 'merge', 'split', 'pages', 'book', 'scans', 'redact',
                   'faces', 'office', 'table', 'text', 'privacy', 'rename', 'extract', 'mono']:
            assert id in ids, id
        page.fill('#galleryFind', 'pdf')
        assert 0 < page.locator('.template').count() < len(ids)
        page.fill('#galleryFind', '')
        page.click('[data-template="merge"]')
        page.locator('#gallery').wait_for(state='hidden')
        assert 'merge' in page.evaluate("forkframe.graph().nodes.map(n=>n.type).join(' ')")
        assert 'Opened' in page.inner_text('#status')
        # The old select keeps working for scripts and tests.
        page.select_option('#preset', 'Web essentials')
        page.wait_for_function(f'{NODES}===5')

        # Command palette: search, arrows and Enter add a node; templates and commands are there too.
        page.keyboard.press('Control+k')
        page.wait_for_function("document.activeElement.id==='commandFind'")
        page.fill('#commandFind', 'aspect')
        assert page.locator('.command').first.get_attribute('data-command') == 'node-crop'
        page.keyboard.press('Enter')
        page.wait_for_function(f'{NODES}===6')
        assert page.evaluate('forkframe.selected().type') == 'crop'
        page.keyboard.press('Control+z')
        page.wait_for_function(f'{NODES}===5')
        page.keyboard.press('Control+k')
        page.wait_for_function("document.activeElement.id==='commandFind'")
        # Ctrl K straight after running a command opens the palette again, even before the page has caught up.
        page.fill('#commandFind', 'aspect')
        page.evaluate("""() => {
          const key = (el, k, ctrl) => el.dispatchEvent(new KeyboardEvent('keydown', {key: k, ctrlKey: !!ctrl, bubbles: true, cancelable: true}));
          key(document.getElementById('commandFind'), 'Enter');
          key(document, 'k', true);
        }""")
        page.wait_for_function(f'{NODES}===6')
        page.wait_for_timeout(200)
        assert page.evaluate("document.getElementById('commands').open")
        page.keyboard.press('Escape')
        page.wait_for_selector('#commandFind', state='detached')
        page.keyboard.press('Control+z')
        page.wait_for_function(f'{NODES}===5')
        page.keyboard.press('Control+k')
        page.wait_for_function("document.activeElement.id==='commandFind'")
        page.fill('#commandFind', 'social')
        assert page.locator('[data-command="template-social"]').count() == 1
        page.fill('#commandFind', 'zzzz')
        assert page.locator('#commandEmpty').is_visible()
        page.fill('#commandFind', 'shortcuts')
        page.keyboard.press('Enter')
        assert page.locator('#keys').is_visible()
        page.keyboard.press('Escape')
        page.locator('#keys').wait_for(state='hidden')
        # ? opens the shortcuts too, but not while typing.
        page.keyboard.press('?')
        assert page.locator('#keys').is_visible()
        page.keyboard.press('Escape')
        page.fill('#search', '?')
        page.locator('#keys').wait_for(state='hidden')
        page.fill('#search', '')

        # Export shows the results under the canvas: files per output, a preview and downloads.
        page.select_option('#preset', 'Social pack')
        page.set_input_files('#files', [png('a.png', (300, 200)), png('b.png', (200, 300), 'blue')])
        page.wait_for_function('forkframe.source().width===300')
        with page.expect_download() as zipped:
            page.click('#run')
        assert zipped.value.suggested_filename.endswith('.zip')
        page.wait_for_selector('#results .resultFile')
        outputs = len(page.evaluate("forkframe.graph().nodes.filter(n=>['out','video','audio','archive'].includes(n.type))"))
        assert page.locator('#results .resultFile').count() == 2 * outputs
        assert page.inner_text('#resultsSum').startswith(f'{2 * outputs} files') and 'from' in page.inner_text('#resultsSum')
        page.locator('#results .resultFile').first.click()
        page.wait_for_selector('#resultView img')
        assert page.evaluate("document.querySelector('#resultView img').naturalWidth") > 0
        with page.expect_download() as one:
            page.click('#resultDownload')
        assert not one.value.suggested_filename.endswith('.zip')
        with page.expect_download() as again:
            page.click('#resultsZip')
        assert again.value.suggested_filename == zipped.value.suggested_filename
        page.click('#resultsClose')
        assert page.locator('#results').count() == 0

        # The editor follows the theme: the canvas takes its colors from the variables.
        surface = "getComputedStyle(document.querySelector('.react-flow')).backgroundColor"
        light = page.evaluate(surface)
        page.evaluate("document.documentElement.dataset.theme='dark'")
        page.wait_for_function(f"{surface}!=={light!r}")
        assert not errors, errors
        browser.close()
