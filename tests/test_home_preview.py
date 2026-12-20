"""Seeing an action before running it: live image preview with hand adjustments, the video timeline,
the PDF page picker and trying an action on one file."""
import io
import subprocess
import tempfile
from pathlib import Path

from PIL import Image, ImageDraw
from playwright.sync_api import sync_playwright
from pypdf import PdfWriter

from support import live_server


def halves():
    """300×200, red on top and blue below."""
    im = Image.new('RGB', (300, 200), 'blue')
    ImageDraw.Draw(im).rectangle((0, 0, 299, 99), fill='red')
    b = io.BytesIO()
    im.save(b, 'PNG')
    return dict(name='halves.png', mimeType='image/png', buffer=b.getvalue())


def test_live_image_and_adjustments():
    with live_server() as srv, sync_playwright() as p:
        b = p.chromium.launch()
        page = b.new_page(viewport={'width': 1280, 'height': 900})
        page.set_default_timeout(15000)
        errors = []
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.goto(srv.url + '/start')
        # The drop zone is in the left column, where the file is shown once it is in.
        drop = page.locator('#drop').bounding_box()
        assert drop['x'] < 200

        page.set_input_files('#quickInput', halves())
        page.wait_for_selector('#quickPreview[data-live] .live[data-ready]')
        shown = page.locator('#quickPreview').bounding_box()
        assert abs(shown['x'] - drop['x']) < 40
        page.wait_for_selector('#liveEstimate')

        # A visible change gets a before/after; a turn changes the shape, so the result is shown alone.
        page.click('[data-action=grayscale]')
        page.wait_for_selector('.liveBox.compare')
        page.click('[data-action=convert-image]')
        page.select_option('#q-fmt', 'jpeg')
        page.click('.adjust summary')
        page.click('#adjRight')
        page.wait_for_selector('.liveBox:not(.compare)')
        assert page.locator('.live figcaption').text_content().count('200 × 300') == 1
        # The preview is drawn turned: red on the right.
        red_right = page.evaluate("""() => {
          const c = document.getElementById('liveAfter'), x = c.getContext('2d');
          const at = (px, py) => [...x.getImageData(Math.floor(px * c.width), Math.floor(py * c.height), 1, 1).data];
          return [at(0.8, 0.5), at(0.2, 0.5)];
        }""")
        assert red_right[0][0] > 200 and red_right[0][2] < 60 and red_right[1][2] > 200, red_right

        # The server does the same.
        with page.expect_download(timeout=20000) as out:
            page.click('#quickRun')
        im = Image.open(out.value.path()).convert('RGB')
        assert im.size == (200, 300)
        assert im.getpixel((160, 150))[0] > 200 and im.getpixel((40, 150))[2] > 200
        page.wait_for_selector('#resultCard')

        # Crop by hand: a square from the middle of the turned image, and the server cuts the same.
        page.click('#adjReset')
        page.click('.chip[data-ratio="1:1"]')
        assert page.locator('#cropSize').text_content() == '200 × 200 px of 300 × 200'
        box = page.locator('#homeCropBox').bounding_box()
        page.mouse.move(box['x'] + box['width'] / 2, box['y'] + box['height'] / 2)
        page.mouse.down()
        page.mouse.move(box['x'] + box['width'] * 2, box['y'] + box['height'] / 2, steps=5)
        page.mouse.up()
        page.click('#cropDone')
        page.wait_for_selector('#liveAfter')
        with page.expect_download(timeout=20000) as out:
            page.click('#quickRun')
        im = Image.open(out.value.path()).convert('RGB')
        assert im.size == (200, 200)
        assert im.getpixel((100, 40))[0] > 200 and im.getpixel((100, 160))[2] > 200
        assert not errors, errors
        b.close()


def test_timeline_pages_and_try():
    with tempfile.TemporaryDirectory() as root, live_server() as srv, sync_playwright() as p:
        clip = Path(root) / 'clip.mp4'
        subprocess.run(['ffmpeg', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=15', '-t', '8',
                        '-pix_fmt', 'yuv420p', str(clip)], check=True)
        b = p.chromium.launch()
        page = b.new_page(viewport={'width': 1280, 'height': 900})
        page.set_default_timeout(20000)
        errors = []
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.goto(srv.url + '/start')

        # Video: the handles set the start and end fields.
        page.set_input_files('#quickInput', str(clip))
        page.click('[data-action=trim]')
        page.wait_for_selector('#timeline')
        track = page.locator('#timeline .track').bounding_box()
        y = track['y'] + track['height'] / 2
        page.mouse.move(track['x'] + 1, y)
        page.mouse.down()
        page.mouse.move(track['x'] + track['width'] * 0.25, y, steps=5)
        page.mouse.up()
        end = page.locator('#timeline .handle.end').bounding_box()
        page.mouse.move(end['x'] + end['width'] / 2, y)
        page.mouse.down()
        page.mouse.move(track['x'] + track['width'] * 0.75, y, steps=5)
        page.mouse.up()
        start, stop = float(page.input_value('#q-start')), float(page.input_value('#q-end'))
        assert abs(start - 2) < 0.3 and abs(stop - 6) < 0.3, (start, stop)

        # Trying it shows the result here: nothing is downloaded and there is no next step.
        page.click('#quickTry')
        page.wait_for_selector('#resultCard.preview .resultView video')
        length = page.wait_for_function("(() => { const v = document.querySelector('#resultCard video'); return v && v.duration > 0 && v.duration; })()").json_value()
        assert abs(length - (stop - start)) < 0.5, length
        assert page.locator('#continue').count() == 0

        # PDF: clicking pages writes the list.
        book = PdfWriter()
        for _ in range(5):
            book.add_blank_page(200, 280)
        book.add_metadata({'/Title': 'Café report'})
        data = io.BytesIO()
        book.write(data)
        page.set_input_files('#quickInput', dict(name='book.pdf', mimeType='application/pdf', buffer=data.getvalue()))
        page.click('[data-action=pages]')
        page.wait_for_selector('#pagePicker .pageGrid li:nth-child(5)')
        page.wait_for_selector('#pagePicker .pageGrid img')
        page.click('#pagesNone')
        for n in (4, 2, 1):
            page.click(f'#pagePicker .pageGrid li:nth-child({n}) .page')
        assert page.input_value('#q-keep') == '4,2,1'
        page.click('#pagePicker .row button:has-text("Reverse")')
        assert page.input_value('#q-keep') == '1,2,4'
        assert 'Café report' in page.locator('#quickFacts').text_content()
        assert not errors, errors
        b.close()
