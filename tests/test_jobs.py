"""The job queue, saved workflows and API keys."""
import base64
import io
import json
import time
import urllib.error
import urllib.request
import uuid
import zipfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import pytest
from PIL import Image

from forkframe import config, jobs, store
from support import live_server

GRAPH = {'version': 3, 'name': 'Thumbs', 'nodes': [
    {'id': 0, 'type': 'src', 'x': 0, 'y': 0},
    {'id': 1, 'type': 'size', 'parent': 0, 'x': 0, 'y': 0, 'w': 50, 'h': 50, 'fit': 'cover'},
    {'id': 2, 'type': 'out', 'parent': 1, 'x': 0, 'y': 0, 'fmt': 'png', 'q': 90}]}


def png(size=(120, 80)):
    buf = io.BytesIO()
    Image.new('RGB', size, 'red').save(buf, 'PNG')
    return buf.getvalue()


def call(url, method='GET', fields=None, body=None, headers=None):
    """(status, headers, body) of one request. fields are multipart (name, filename, bytes)."""
    headers = dict(headers or {})
    if fields is not None:
        boundary = uuid.uuid4().hex
        out = io.BytesIO()
        for name, filename, data in fields:
            disposition = f'form-data; name="{name}"' + (f'; filename="{filename}"' if filename else '')
            out.write(f'--{boundary}\r\nContent-Disposition: {disposition}\r\n\r\n'.encode() + data + b'\r\n')
        out.write(f'--{boundary}--\r\n'.encode())
        body, headers['Content-Type'] = out.getvalue(), 'multipart/form-data; boundary=' + boundary
    req = urllib.request.Request(url, body, headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=60) as res:
            return res.status, res.headers, res.read()
    except urllib.error.HTTPError as exc:
        return exc.code, exc.headers, exc.read()


def until_done(url, headers=None):
    for _ in range(300):
        status, _, body = call(url, headers=headers)
        job = json.loads(body)
        if job['status'] not in ('queued', 'running'):
            return job
        time.sleep(0.1)
    raise AssertionError('job did not finish')


def test_jobs_over_http():
    with live_server() as srv:
        files = [('graph', None, json.dumps(GRAPH).encode()), ('files', 'a.png', png()), ('files', 'b.png', png((60, 90)))]
        status, headers, body = call(srv.url + '/api/v2/jobs', 'POST', files)
        assert status == 202, body
        job = json.loads(body)
        assert headers['Location'] == job['url'] == '/api/v2/jobs/' + job['id'] and job['status'] in ('queued', 'running')
        done = until_done(srv.url + job['url'])
        assert done['status'] == 'done' and done['result']['count'] == 2 and done['result']['name'] == 'Forkframe.zip'
        assert done['result']['report']['2'] == {'done': 2, 'skipped': 0} and done['expires'] > done['finished']
        status, headers, body = call(srv.url + job['url'] + '/result')
        assert status == 200 and headers['X-Forkframe-Count'] == '2'
        with zipfile.ZipFile(io.BytesIO(body)) as z:
            assert sorted(z.namelist()) == ['a.png', 'b.png']
            assert Image.open(io.BytesIO(z.read('b.png'))).size == (50, 50)
        assert call(srv.url + job['url'] + '/result')[0] == 200, 'results can be downloaded again'
        assert call(srv.url + job['url'], 'DELETE')[0] == 204
        assert call(srv.url + job['url'])[0] == 404

        # Errors: an invalid graph is refused before queueing; a broken file fails the job.
        bad = {**GRAPH, 'nodes': [*GRAPH['nodes'][:2], {**GRAPH['nodes'][2], 'fmt': 'bmp'}]}
        status, _, body = call(srv.url + '/api/v2/jobs', 'POST', [('graph', None, json.dumps(bad).encode()), ('files', 'a.png', png())])
        assert status == 400 and json.loads(body) == {'error': 'Check the settings of this node.', 'node': 2}
        status, _, body = call(srv.url + '/api/v2/jobs', 'POST', [('graph', None, json.dumps(GRAPH).encode()), ('files', 'a.png', b'not a png')])
        failed = until_done(srv.url + json.loads(body)['url'])
        assert failed['status'] == 'failed' and failed['node'] == 2 and 'a.png' in failed['error']
        status, _, body = call(srv.url + failed['url'] + '/result')
        assert status == 400 and json.loads(body)['node'] == 2

        # More runs than workers wait in the queue instead of being refused.
        def run(i):
            return call(srv.url + '/api/v2/run?single=1', 'POST', [('graph', None, json.dumps(GRAPH).encode()), ('files', f'{i}.png', png())])
        with ThreadPoolExecutor(5) as pool:
            results = list(pool.map(run, range(5)))
        assert [r[0] for r in results] == [200] * 5
        assert all(Image.open(io.BytesIO(r[2])).size == (50, 50) for r in results)
    assert not srv_jobs_left(), 'stopping the server removes job folders'


def srv_jobs_left():
    import tempfile
    root = Path(config.JOBS_ROOT or tempfile.gettempdir())
    return [p for p in root.glob('forkframe-jobs-*') if any(p.iterdir())]


def test_queue_limits_cancel_and_cleanup(tmp_path, monkeypatch):
    def submit(queue, size=(40, 40)):
        folder = queue.folder()
        (folder / 'inputs').mkdir()
        (folder / 'inputs' / 'a.png').write_bytes(png(size))
        return queue.submit(folder, GRAPH, {0: [('a.png', folder / 'inputs' / 'a.png')]})

    queue = jobs.Queue(workers=1, size=1)
    try:
        first, second = submit(queue), submit(queue)
        with pytest.raises(jobs.Busy):
            submit(queue)
        queue.cancel(second)
        assert second.status == 'cancelled' and not second.folder.exists() and queue.get(second.id) is None
        assert first.ended.wait(60) and first.status == 'done'
        assert Path(first.result['path']).is_file() and not (first.folder / 'inputs').exists()
        queue.expire(time.time() + config.RESULT_MINUTES * 60 + 1)
        assert queue.get(first.id) is None and not first.folder.exists()

        # A job that runs too long is stopped and reported.
        monkeypatch.setattr(config, 'JOB_MINUTES', 0.0001)
        slow = submit(queue)
        assert slow.ended.wait(60) and slow.status == 'failed' and slow.code == 504 and 'longer than' in slow.error
    finally:
        queue.stop()
    assert not queue.root.exists()


def test_keys_workflows_and_password(monkeypatch):
    key = store.add_key('ci-' + uuid.uuid4().hex[:8])
    with pytest.raises(ValueError):
        store.add_key('Bad Name')
    with live_server() as srv:
        # Save the graph under a name, then run it with files only.
        status, _, body = call(srv.url + '/api/v2/workflows/thumbs', 'PUT', body=json.dumps(GRAPH).encode())
        assert status == 200 and json.loads(body)['run'] == '/api/v2/workflows/thumbs/run'
        assert any(w['name'] == 'thumbs' and w['title'] == 'Thumbs' for w in json.loads(call(srv.url + '/api/v2/workflows')[2]))
        assert call(srv.url + '/api/v2/workflows/Bad!', 'PUT', body=b'{}')[0] in (400, 404)
        assert call(srv.url + '/api/v2/workflows/broken', 'PUT', body=b'{"version": 3}')[0] == 400

        bearer = {'Authorization': 'Bearer ' + key}
        status, headers, body = call(srv.url + '/api/v2/workflows/thumbs/run?single=1', 'POST', [('files', 'x.png', png())], headers=bearer)
        assert status == 200 and Image.open(io.BytesIO(body)).size == (50, 50)
        status, _, body = call(srv.url + '/api/v2/workflows/thumbs/jobs', 'POST', [('files', 'x.png', png())], headers=bearer)
        url = srv.url + json.loads(body)['url']
        assert status == 202 and until_done(url, bearer)['status'] == 'done'
        assert call(url)[0] == 404, 'a job made with a key is hidden from other callers'
        assert call(url + '/result', headers=bearer)[0] == 200
        assert call(srv.url + '/api/v2/workflows/nope/run', 'POST', [('files', 'x.png', png())])[0] == 404
        assert call(srv.url + '/api/v2/workflows', headers={'Authorization': 'Bearer ffk_wrong'})[0] == 401

        # With a server password, browsers use it and scripts may use a key instead.
        monkeypatch.setattr(config, 'PASSWORD', 'p' * 20)
        assert call(srv.url + '/api/v2/workflows')[0] == 401
        assert call(srv.url + '/api/v2/workflows', headers=bearer)[0] == 200
        basic = 'Basic ' + base64.b64encode(b'forkframe:' + b'p' * 20).decode()
        assert call(srv.url + '/api/v2/workflows', headers={'Authorization': basic})[0] == 200
        assert call(srv.url + '/healthz')[0] == 200
        monkeypatch.setattr(config, 'PASSWORD', '')

        assert call(srv.url + '/api/v2/workflows/thumbs', 'DELETE')[0] == 204
        assert call(srv.url + '/api/v2/workflows/thumbs')[0] == 404
    name = next(k['name'] for k in store.keys() if store.check_key(key) == k['name'])
    assert store.remove_key(name) and store.check_key(key) is None
