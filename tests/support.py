"""Shared paths for the test suite."""
import time
from contextlib import contextmanager
from pathlib import Path
from threading import Thread
from types import SimpleNamespace

ROOT = Path(__file__).resolve().parents[1]

# The editor exposes read-only helpers for tests as window.forkframe.
RECIPE = 'forkframe.recipe()'
NODES = 'forkframe.graph().nodes.length'
SOURCE_WIDTH = 'forkframe.source().width'


def png(name, size=(120, 80), color='red', mode='RGB'):
    """A PNG upload for Playwright's set_input_files."""
    import io
    from PIL import Image
    buf = io.BytesIO()
    Image.new(mode, size, color).save(buf, 'PNG')
    return dict(name=name, mimeType='image/png', buffer=buf.getvalue())


def preview(page):
    """The inspector preview canvas as a Pillow image."""
    import base64
    import io
    from PIL import Image
    data = page.evaluate("document.getElementById('preview').toDataURL('image/png')")
    return Image.open(io.BytesIO(base64.b64decode(data.split(',')[1]))).convert('RGBA')


def unzip(path):
    """Names and bytes of a downloaded ZIP."""
    import zipfile
    with zipfile.ZipFile(path) as z:
        return {name: z.read(name) for name in z.namelist()}


@contextmanager
def live_server(app=None):
    """Run the real app (or the given one) with uvicorn on a free port in a background thread."""
    import uvicorn
    from forkframe.app import create_app
    from forkframe.cli import bind

    sock = bind('127.0.0.1', 0)
    port = sock.getsockname()[1]
    server = uvicorn.Server(uvicorn.Config(app or create_app(), log_level='warning'))
    thread = Thread(target=server.run, kwargs={'sockets': [sock]}, daemon=True)
    thread.start()
    deadline = time.time() + 10
    while not server.started:
        if time.time() > deadline or not thread.is_alive():
            raise RuntimeError('Test server did not start')
        time.sleep(0.02)
    try:
        yield SimpleNamespace(server_port=port, url=f'http://127.0.0.1:{port}')
    finally:
        server.should_exit = True
        thread.join(10)
