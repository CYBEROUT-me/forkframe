"""Groups, copy and paste, If / Else, a second source, and the API command running the same graph."""
import io
import json
import urllib.request
import uuid

from PIL import Image
from playwright.sync_api import sync_playwright

from support import NODES, SOURCE_WIDTH, live_server, png, unzip


def post_run(url, graph, files):
    """POST /api/v2/run as multipart, the way the curl command does."""
    boundary = uuid.uuid4().hex
    body = io.BytesIO()
    parts = [('graph', None, json.dumps(graph).encode())] + [(field, f['name'], f['buffer']) for field, f in files]
    for field, name, data in parts:
        body.write(f'--{boundary}\r\nContent-Disposition: form-data; name="{field}"'.encode())
        if name:
            body.write(f'; filename="{name}"\r\nContent-Type: application/octet-stream'.encode())
        body.write(b'\r\n\r\n' + data + b'\r\n')
    body.write(f'--{boundary}--\r\n'.encode())
    req = urllib.request.Request(url + '/api/v2/run', body.getvalue(), {'Content-Type': 'multipart/form-data; boundary=' + boundary})
    with urllib.request.urlopen(req) as res:
        return res.read()


def test_advanced():
    wide, tall, second = png('wide.png', (60, 40), 'red'), png('tall.png', (40, 60), 'green'), png('second.png', (90, 80), 'blue')
    with live_server() as srv, sync_playwright() as p:
        b = p.chromium.launch()
        page = b.new_page(viewport=dict(width=1500, height=960))
        page.set_default_timeout(8000)
        errors = []
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.goto(srv.url)
        page.evaluate("localStorage.clear();localStorage.guideSeen='yes'")
        page.reload()

        # Group, copy, paste and delete.
        page.click('#node1')
        page.click('#node2', modifiers=['Shift'])
        page.keyboard.press('Control+g')
        assert page.locator('.grouped').count() == 2
        page.keyboard.press('Control+c')
        page.keyboard.press('Control+v')
        assert page.locator('.node').count() == 7
        assert page.evaluate('forkframe.node(6).parent===5')
        page.keyboard.press('Delete')
        assert page.locator('.node').count() == 5
        page.click('#node1', button='right')
        page.click('[data-action=auto]')
        page.click('#compare')
        assert page.locator('#comparison').is_visible()
        page.keyboard.press('Escape')

        # If / Else on an image branch: landscape images go one way, the rest the other.
        page.click('#node2')
        page.click('[data-type=gate]')
        assert page.evaluate('forkframe.node(5).type') == 'gate'
        assert page.evaluate('forkframe.node(5).rule') == 'wide'
        page.set_input_files('#files', [wide, tall])
        page.wait_for_function(f'{SOURCE_WIDTH}===60')

        # A second source with its own files and output.
        page.click('[data-type=src]')
        assert page.evaluate('forkframe.selected().type') == 'src'
        with page.expect_file_chooser() as dialog:
            page.click('#chooseFiles')
        dialog.value.set_files(second)
        page.wait_for_function('Object.keys(forkframe.state.batches).length===2')
        page.click('#auto')
        with page.expect_download() as result:
            page.click('#run')
        files = unzip(result.value.path())
        print(sorted(files), page.evaluate("forkframe.graph().nodes.map(n=>n.id+':'+n.type+'<'+n.parent+(n.lane||'')).join(' ')"))
        assert len(files) == 5
        webp = [n for n in files if n.endswith('wide.webp')]
        assert len(webp) == 1 and not any(n.endswith('tall.webp') for n in files)
        assert any(n.endswith('second.png') and Image.open(io.BytesIO(files[n])).getpixel((4, 4))[2] > 240 for n in files)
        count = page.evaluate(NODES)

        # The API command carries the same graph; running it gives the same files.
        page.click('#api')
        code = page.input_value('#code')
        assert '/api/v2/run' in code and "-F 'files:" in code
        graph = json.loads(code.split("--form-string 'graph=")[1].split("' -F")[0].replace("'\\''", "'"))
        sid = next(n['id'] for n in graph['nodes'] if n['type'] == 'src' and n['id'])
        api = unzip(io.BytesIO(post_run(srv.url, graph, [('files', wide), ('files', tall), (f'files:{sid}', second)])))
        assert sorted(api) == sorted(files)
        page.keyboard.press('Escape')

        # Save, open over another template, reload.
        page.click('#fileMenu')  # Save JSON is in the Workflow menu
        with page.expect_download() as saved:
            page.click('#save')
        page.select_option('#preset', 'Monochrome')
        page.set_input_files('#json', saved.value.path())
        page.wait_for_function(f'{NODES}==={count}')
        assert page.locator('.grouped').count() == 2
        page.reload()
        assert page.locator('.node').count() == count
        page.click(f'#node{sid}')
        assert page.locator('#chooseFiles').is_visible()
        assert not errors, errors
        b.close()
