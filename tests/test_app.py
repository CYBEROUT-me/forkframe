"""HTTP contract of the FastAPI app: JSON errors, limits, temp cleanup, concurrency."""
import io
import json
import tempfile
import time
import urllib.error
import urllib.request
import wave
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from support import live_server


def call(url, body=b'', recipe=None, method='POST'):
    headers = {'X-Recipe': recipe if isinstance(recipe, str) else json.dumps(recipe)} if recipe is not None else {}
    req = urllib.request.Request(url, data=body if method == 'POST' else None, method=method, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=60) as res:
            return res.status, res.headers.get('Content-Type'), res.read()
    except urllib.error.HTTPError as exc:
        return exc.code, exc.headers.get('Content-Type'), exc.read()


def tone(seconds=1):
    buf = io.BytesIO()
    with wave.open(buf, 'wb') as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(8000)
        w.writeframes(b'\x00\x10' * 8000 * seconds)
    return buf.getvalue()


def leftovers():
    return set(Path(tempfile.gettempdir()).glob('forkframe-*'))


def test_errors_are_json_with_readable_messages():
    with live_server() as srv:
        status, kind, body = call(srv.url + '/api/v1/run', b'not an image', [{'fmt': 'png', 'q': 90, 'steps': []}])
        assert status == 400 and kind == 'application/json'
        assert json.loads(body) == {'error': 'Invalid image or recipe.'}

        status, _, body = call(srv.url + '/api/v1/run', b'x')
        assert status == 400 and 'X-Recipe' in json.loads(body)['error']

        status, _, body = call(srv.url + '/api/v1/media', tone(), {'fmt': 'mkv'})
        assert status == 400 and json.loads(body) == {'error': 'Choose a supported output format.'}
        status, _, body = call(srv.url + '/api/v1/media', tone(), {'fmt': 'gif'})
        assert status == 400 and json.loads(body) == {'error': 'No video track. Choose an audio output.'}

        assert call(srv.url + '/nope', method='GET')[0] == 404


def test_media_cleans_up_and_server_stays_responsive():
    before = leftovers()
    with live_server() as srv:
        status, kind, body = call(srv.url + '/api/v1/tracks', tone(), {})
        assert status == 200 and json.loads(body) == {'video': False, 'audio': True}

        # A render runs in a worker thread, so health checks answer meanwhile.
        with ThreadPoolExecutor(2) as pool:
            job = pool.submit(call, srv.url + '/api/v1/media', tone(20), {'fmt': 'mp3', 'normalize': True})
            started = time.time()
            assert call(srv.url + '/healthz', method='GET')[0] == 200
            assert time.time() - started < 2
            status, kind, body = job.result()
        assert status == 200 and kind == 'audio/mpeg' and len(body) > 1000
    time.sleep(0.2)
    assert leftovers() <= before, leftovers() - before
