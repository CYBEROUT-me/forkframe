"""Video and audio in one graph: a frame, a converted clip and an MP3, all made on the server."""
import io
import json
import subprocess
import tempfile
from pathlib import Path

from PIL import Image
from playwright.sync_api import sync_playwright

from support import RECIPE, live_server, unzip


def probe(path):
    return json.loads(subprocess.check_output(['ffprobe', '-v', 'error', '-show_streams', '-show_format', '-of', 'json', str(path)]))


def test_graph():
    with tempfile.TemporaryDirectory() as root, live_server() as srv, sync_playwright() as p:
        root = Path(root)
        clip = root / 'sample.mp4'
        subprocess.run(['ffmpeg', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=15', '-f', 'lavfi', '-i',
                        'sine=frequency=440', '-t', '2', '-c:v', 'libx264', '-c:a', 'aac', str(clip)], check=True)
        b = p.chromium.launch()
        page = b.new_page(viewport={'width': 1440, 'height': 900})
        errors = []
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.set_default_timeout(8000)
        page.goto(srv.url)
        page.evaluate("localStorage.clear();localStorage.guideSeen='yes'")
        page.reload()

        # Images only in the workflow: a video opens the video template.
        page.set_input_files('#files', clip)
        page.wait_for_function("forkframe.graph().name==='Video assets'")
        page.wait_for_function("[...forkframe.state.frames.values()].some(f=>typeof f!=='string')")
        page.click('#node1')
        page.fill('#av-start', '0.5')
        page.press('#av-start', 'Tab')
        page.wait_for_function("typeof forkframe.state.frames.get('#sample.mp4#0.5')==='object'")

        # Grayscale on the frame branch, a video output from the source, a trimmed MP3.
        page.click('#node2')
        page.click('.entry[data-type="mono"]')
        page.click('.entry[data-type="video"]')
        assert page.evaluate('forkframe.selected().type') == 'video'
        assert page.evaluate('forkframe.selected().parent') == 0
        page.fill('#av-width', '320')
        page.press('#av-width', 'Tab')
        page.click('#node4')
        page.fill('#av-end', '1')
        page.press('#av-end', 'Tab')
        with page.expect_download(timeout=20000) as saved:
            page.click('#run')
        files = unzip(saved.value.path())
        print(sorted(files))
        frame = next(n for n in files if n.endswith('.webp'))
        image = Image.open(io.BytesIO(files[frame]))
        assert image.size == (1280, 720)
        small = image.convert('RGB').resize((10, 10))
        assert all(max(rgb) - min(rgb) < 5 for rgb in (small.getpixel((x, y)) for x in range(10) for y in range(10)))
        for name, data in files.items():
            (root / name.replace('/', '-')).write_bytes(data)
        sound = next(root / n.replace('/', '-') for n in files if n.endswith('.mp3'))
        movie = next(root / n.replace('/', '-') for n in files if n.endswith('.mp4'))
        assert abs(float(probe(sound)['format']['duration']) - 1) < .15
        assert probe(movie)['streams'][0]['width'] == 320
        assert page.inner_text('#node4 .badge') == '✓ 1'

        # Saving and opening the workflow keeps every setting.
        rows = page.evaluate(RECIPE)
        page.click('#fileMenu')  # Save JSON is in the Workflow menu
        with page.expect_download() as recipe:
            page.click('#save')
        page.select_option('#preset', 'Monochrome')
        page.set_input_files('#json', recipe.value.path())
        page.wait_for_function("forkframe.graph().name==='Video assets'")
        assert page.evaluate(RECIPE) == rows

        # A video without sound: Extract audio skips it, the rest still runs.
        silent = root / 'silent.mp4'
        subprocess.run(['ffmpeg', '-v', 'error', '-i', str(clip), '-an', '-c:v', 'copy', str(silent)], check=True)
        page.set_input_files('#files', silent)
        page.wait_for_function("forkframe.source().name==='silent.mp4'")
        assert page.evaluate(RECIPE) == rows
        with page.expect_download(timeout=20000) as result:
            page.click('#run')
        assert not any(n.endswith('.mp3') for n in unzip(result.value.path()))
        assert page.inner_text('#node4 .badge') == '– 1'

        # An MP3 into the same workflow: only the audio branch takes it.
        page.set_input_files('#files', sound)
        page.wait_for_function("forkframe.source().media==='audio'")
        with page.expect_download() as result:
            page.click('#run')
        assert list(unzip(result.value.path())) == [sound.name]
        assert page.inner_text('#node1 .badge') == '– 1'
        assert not errors, errors
        b.close()
