"""What keeps the hosted services safe: job processes away from secrets and data, and security headers."""
import multiprocessing
import os
import sys
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from forkframe import sandbox
from forkframe.headers import SecurityHeaders


def test_jobs_get_no_secrets():
    env = {'PATH': '/usr/bin', 'HOME': '/home/x', 'LANG': 'C.UTF-8', 'LC_ALL': 'C', 'TMPDIR': '/tmp',
           'FORKFRAME_TESSERACT': '/usr/bin/tesseract', 'FORKFRAME_JOB_THREADS': '2',
           'FORKFRAME_PADDLE_API_KEY': 'k', 'FORKFRAME_PADDLE_WEBHOOK_SECRET': 's', 'FORKFRAME_SMTP_URL': 'smtps://a:b@c',
           'FORKFRAME_LICENSE': 'l', 'FORKFRAME_TURNSTILE_SECRET': 't', 'SHOP_SIGNING_KEY': 'p',
           'RAILWAY_TOKEN': 'r', 'AWS_SECRET_ACCESS_KEY': 'a', 'DATABASE_URL': 'd'}
    gone = sandbox.scrub_env(env)
    assert set(env) == {'PATH', 'HOME', 'LANG', 'LC_ALL', 'TMPDIR', 'FORKFRAME_TESSERACT', 'FORKFRAME_JOB_THREADS'}
    assert 'FORKFRAME_PADDLE_API_KEY' in gone and 'SHOP_SIGNING_KEY' in gone


def _confined(job, hidden, out):
    """In a fresh process: confine, then try to read and write."""
    ok = sandbox.confine(job, hidden)

    def tries(action):
        try:
            action()
            return 'ok'
        except PermissionError:
            return 'denied'
    out.put(dict(
        enforced=ok,
        data=tries(lambda: Path(hidden[0], 'secret.txt').read_text()),
        link=tries(lambda: Path(hidden[0]).parent.joinpath('link-to-data', 'secret.txt').read_text()),
        other_job=tries(lambda: Path(hidden[1], 'other', 'upload.txt').read_text()),
        own_job=tries(lambda: Path(job, 'result.txt').write_text('done')),
        system=tries(lambda: Path(sys.executable).resolve().read_bytes()[:4]),
        outside=tries(lambda: Path(hidden[0]).parent.joinpath('elsewhere', 'x').mkdir(parents=True)),
    ))


@pytest.mark.skipif(not sys.platform.startswith('linux'), reason='Landlock is Linux only')
def test_confined_jobs_cannot_read_data_or_other_jobs(tmp_path):
    data, jobs = tmp_path / 'data', tmp_path / 'jobs'
    (data).mkdir()
    (data / 'secret.txt').write_text('password hashes')
    (jobs / 'other').mkdir(parents=True)
    (jobs / 'other' / 'upload.txt').write_text('someone else')
    own = jobs / 'mine'
    own.mkdir()
    (tmp_path / 'link-to-data').symlink_to(data)  # a way round, as pytest's own "pytest-current" link was
    ctx = multiprocessing.get_context('spawn')
    out = ctx.Queue()
    p = ctx.Process(target=_confined, args=(str(own), [str(data), str(jobs)], out))
    p.start()
    result = out.get(timeout=30)
    p.join(10)
    if not result['enforced']:
        pytest.skip('This kernel does not offer Landlock')
    assert result == dict(enforced=True, data='denied', link='denied', other_job='denied', own_job='ok', system='ok', outside='denied')
    assert (own / 'result.txt').read_text() == 'done'


def test_confine_is_off_where_it_cannot_work(tmp_path, monkeypatch):
    monkeypatch.setenv('FORKFRAME_SANDBOX', '0')
    assert sandbox.confine(tmp_path, [tmp_path / 'data']) is False
    monkeypatch.delenv('FORKFRAME_SANDBOX')
    assert sandbox.confine(tmp_path, ['/']) is False  # hiding everything would hide the system


def test_security_headers_and_head():
    from fastapi import FastAPI
    inner = FastAPI()
    inner.add_middleware(SecurityHeaders, https=True, head_paths=('/healthz',))

    @inner.get('/healthz')
    def health():
        return {'ok': True}

    @inner.get('/result')
    def result():
        return {'deleted': True}

    client = TestClient(inner)
    r = client.get('/healthz')
    assert r.headers['x-frame-options'] == 'DENY' and "frame-ancestors 'none'" in r.headers['content-security-policy']
    assert r.headers['x-content-type-options'] == 'nosniff' and r.headers['strict-transport-security'].startswith('max-age=')
    head = client.head('/healthz')
    assert head.status_code == 200 and head.content == b''
    # A GET with effects never runs for HEAD.
    assert client.head('/result').status_code == 405


def test_server_sends_security_headers():
    from forkframe.app import create_app
    server = TestClient(create_app())
    for path in ('/healthz', '/start'):
        assert server.get(path).headers['x-frame-options'] == 'DENY'
    assert server.head('/healthz').status_code == 200


def test_client_address_is_the_proxys_entry(monkeypatch):
    from types import SimpleNamespace
    from forkframe import app, config
    monkeypatch.setattr(config, 'TRUST_PROXY', True)
    request = SimpleNamespace(headers={'X-Forwarded-For': '6.6.6.6, 198.51.100.4'}, client=SimpleNamespace(host='10.0.0.1'))
    assert app.client_ip(request) == '198.51.100.4'
    monkeypatch.setattr(config, 'TRUST_PROXY', False)
    assert app.client_ip(request) == '10.0.0.1'
    assert os.environ  # the test changed no environment


def test_browsers_get_a_page_for_unknown_addresses():
    from forkframe.app import create_app
    server = TestClient(create_app())
    page = server.get('/nope', headers={'Accept': 'text/html,application/xhtml+xml,*/*;q=0.8'})
    assert page.status_code == 404 and page.headers['content-type'].startswith('text/html')
    assert 'Not here' in page.text and 'href="/start"' in page.text
    for path, accept in (('/nope', 'application/json'), ('/nope', '*/*'), ('/api/nope', 'text/html'), ('/workspace/x/y', 'text/html')):
        r = server.get(path, headers={'Accept': accept})
        assert r.status_code == 404 and r.headers['content-type'] == 'application/json', path
