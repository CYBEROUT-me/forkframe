"""Blur, Sharpen and Watermark: the browser preview matches what the server exports."""
import io

from PIL import Image
from playwright.sync_api import sync_playwright

from forkframe.ops.images import render
from support import RECIPE, SOURCE_WIDTH, live_server, preview, unzip


def test_effects():
    def stripes():
        im = Image.new('RGBA', (240, 160))
        im.putdata([(90, 110, 140, 255) if (x // 12) % 2 else (170, 150, 120, 255)
                    for y in range(160) for x in range(240)])
        buf = io.BytesIO()
        im.save(buf, 'PNG')
        return buf.getvalue()

    def reds(im, box):
        part = im.crop(box)
        return sum(1 for x in range(part.width) for y in range(part.height)
                   if (lambda r, g, b, a: r > 200 and g < 90 and b < 90)(*part.getpixel((x, y))))

    data = stripes()
    original = Image.open(io.BytesIO(data)).convert('RGBA')
    with live_server() as srv, sync_playwright() as p:
        browser = p.chromium.launch()
        page = browser.new_page(viewport={'width': 1440, 'height': 900})
        page.set_default_timeout(8000)
        errors = []
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.goto(srv.url)
        page.evaluate("localStorage.clear();localStorage.guideSeen='yes'")
        page.reload()
        page.fill('#search', 'gaussian')
        assert page.locator('.entry').evaluate_all('(n)=>n.map(e=>e.dataset.type)') == ['blur']
        page.fill('#search', '')
        page.set_input_files('#files', dict(name='stripes.png', mimeType='image/png', buffer=data))
        page.wait_for_function(f'{SOURCE_WIDTH}===240')
        page.click('#node2')
        page.select_option('#fmt', 'png')
        page.click('#node1')
        for sel, value in [('#w', '240'), ('#h', '160')]:
            page.fill(sel, value)
            page.locator(sel).dispatch_event('change')

        def export():
            """The last step, the preview of the output and the exported image."""
            rows = page.evaluate(RECIPE)
            page.click('#node2')
            web = preview(page)
            with page.expect_download() as out:
                page.click('#run')
            server = Image.open(io.BytesIO(unzip(out.value.path())['1/stripes.png'])).convert('RGBA')
            return rows[0][-2], web, server

        # Blur: Gaussian sigma in px, edges extended in both renderers.
        page.click('#node2')
        page.click('.entry[data-type="blur"]')
        assert page.locator('#blurBox').is_visible() and not page.locator('#markBox').is_visible()
        page.locator('#radius').evaluate("e=>{e.value='3';e.dispatchEvent(new Event('change'))}")
        assert page.evaluate('forkframe.selected().radius') == 3
        step, web, api = export()
        assert step == {'type': 'blur', 'radius': 3}
        assert web.size == api.size == original.size
        worst = max(abs(a - b) for x in range(0, 240, 7) for y in range(0, 160, 9)
                    for a, b in zip(web.getpixel((x, y)), api.getpixel((x, y))))
        print('blur max diff', worst)
        assert worst <= 6
        assert web.getpixel((12, 80)) != original.getpixel((12, 80))
        assert abs(api.getpixel((0, 0))[0] - original.getpixel((0, 0))[0]) < 30, 'edges must not fade'

        # Sharpen: unsharp mask, radius 2 px, amount from the intensity slider.
        page.click('#node5')
        page.click('#remove')
        page.click('#node2')
        page.click('.entry[data-type="sharpen"]')
        assert page.locator('#adjust').is_visible() and page.evaluate('forkframe.selected().amount') == 100
        page.locator('#amount').evaluate("e=>{e.value='150';e.dispatchEvent(new Event('change'))}")
        step, web, api = export()
        assert step == {'type': 'sharpen', 'amount': 150}
        worst = max(abs(a - b) for x in range(0, 240, 5) for y in range(0, 160, 9)
                    for a, b in zip(web.getpixel((x, y))[:3], api.getpixel((x, y))[:3]))
        print('sharpen max diff', worst)
        assert worst <= 8
        assert api.getpixel((11, 80))[0] > original.getpixel((11, 80))[0] + 20, 'edge contrast should grow'

        # Watermark: fonts differ between Chromium and Pillow, so compare placement only.
        page.click('#node5')
        page.click('#remove')
        page.click('#node2')
        page.click('.entry[data-type="watermark"]')
        assert page.locator('#markBox').is_visible()
        for sel, value in [('#markText', 'WWWW'), ('#markSize', '20'), ('#markOpacity', '100')]:
            page.fill(sel, value)
            page.locator(sel).dispatch_event('change')
        page.locator('#markColor').evaluate("e=>{e.value='#ff0000';e.dispatchEvent(new Event('change'))}")
        step, web, api = export()
        assert step == {'type': 'watermark', 'text': 'WWWW', 'size': 20, 'opacity': 100, 'color': '#ff0000', 'pos': 'br'}
        for im in (web, api):
            assert reds(im, (120, 80, 240, 160)) > 300 and reds(im, (0, 0, 120, 80)) == 0
        page.click('#node5')
        page.select_option('#markPos', 'tile')
        step, web, api = export()
        for im in (web, api):
            assert reds(im, (0, 0, 120, 80)) > 100 and reds(im, (120, 80, 240, 160)) > 100
        page.click('#node5')
        page.fill('#markText', '')
        page.locator('#markText').dispatch_event('change')
        assert page.evaluate('forkframe.selected().text') == 'WWWW', 'empty text must be rejected'

        # Save and reload keeps the new parameters.
        page.reload()
        assert page.evaluate(RECIPE)[0][-2]['pos'] == 'tile'

        # Crop: percent of the image at that step, the same pixels in the preview and the export.
        page.set_input_files('#files', dict(name='stripes.png', mimeType='image/png', buffer=data))
        page.wait_for_function(f'{SOURCE_WIDTH}===240')
        page.click('#node5')
        page.click('#remove')
        page.click('#node2')
        page.fill('#search', 'aspect')
        assert page.locator('.entry').evaluate_all('(n)=>n.map(e=>e.dataset.type)') == ['crop']
        page.click('.entry[data-type="crop"]')
        page.fill('#search', '')
        assert page.evaluate('forkframe.selected()')['w'] == 100
        assert page.locator('.cropBox').is_visible()
        for sel, value in [('#crop-w', '50'), ('#crop-h', '50'), ('#crop-left', '10'), ('#crop-top', '12.5')]:
            page.fill(sel, value)
            page.locator(sel).dispatch_event('change')
        assert '120 × 80 px of 240 × 160' in page.inner_text('#info')
        step, web, api = export()
        assert step == {'type': 'crop', 'left': 10, 'top': 12.5, 'w': 50, 'h': 50}
        assert web.size == api.size == (120, 80)
        assert web.tobytes() == api.tobytes() == original.crop((24, 20, 144, 100)).tobytes()
        # Dragging moves the box inside the image; a preset picks the largest centered box of that ratio.
        page.click('#node5')
        box = page.locator('.cropBox').bounding_box()
        page.mouse.move(box['x'] + box['width'] / 2, box['y'] + box['height'] / 2)
        page.mouse.down()
        page.mouse.move(box['x'] + box['width'] * 3, box['y'] + box['height'] / 2, steps=4)
        page.mouse.up()
        assert page.evaluate('forkframe.selected().left') == 50
        page.click('[data-ratio="1:1"]')
        assert page.evaluate('[forkframe.selected().w,forkframe.selected().h,forkframe.selected().ratio]') == [66.67, 100, '1:1']
        step, web, api = export()
        assert web.size == api.size == (160, 160)
        assert not errors, errors
        browser.close()

    # The API rejects malformed effect parameters.
    good = {'fmt': 'png', 'q': 90, 'steps': [{'type': 'blur', 'radius': 2}]}
    render(data, [good])
    for step in [{'type': 'blur', 'radius': 0}, {'type': 'blur', 'radius': 2.5}, {'type': 'sharpen', 'amount': 201},
                 {'type': 'watermark', 'text': '', 'size': 5, 'opacity': 50, 'color': '#ffffff', 'pos': 'br'},
                 {'type': 'watermark', 'text': 'a\nb', 'size': 5, 'opacity': 50, 'color': '#ffffff', 'pos': 'br'},
                 {'type': 'watermark', 'text': 'ok', 'size': 0, 'opacity': 50, 'color': '#ffffff', 'pos': 'br'},
                 {'type': 'watermark', 'text': 'ok', 'size': 5, 'opacity': 50, 'color': '#ffffff', 'pos': 'middle'}]:
        try:
            render(data, [dict(good, steps=[step])])
        except (ValueError, KeyError, TypeError):
            continue
        raise AssertionError(step)
    print('Effects PASS')
