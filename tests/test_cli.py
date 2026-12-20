"""The forkframe command in both editions."""
import importlib.util
import json
import os
import subprocess
import sys
import urllib.error
import urllib.request
from pathlib import Path

SRC = str(Path(__file__).resolve().parents[1] / 'src')


def start(tmp_path, *args, **env):
    environ = dict(os.environ, PYTHONPATH=SRC, FORKFRAME_DB=str(tmp_path / 'db.sqlite3'), **env)
    for key in ('PORT', 'HOST', 'RAILWAY_ENVIRONMENT_ID', 'RAILWAY_PROJECT_ID', 'FORKFRAME_ORIGIN', 'FORKFRAME_PREVIEW_PASSWORD'):
        environ.pop(key, None)
    return subprocess.Popen([sys.executable, '-m', 'forkframe', '--no-browser', *args],
                            stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=environ, text=True)


def get(port, path):
    try:
        with urllib.request.urlopen(f'http://127.0.0.1:{port}{path}', timeout=5) as res:
            return res.status, res.read().decode()
    except urllib.error.HTTPError as exc:
        return exc.code, ''


# The public Community repository has no Business code; there only the community half runs.
BUSINESS = importlib.util.find_spec('forkframe_ee') is not None


def test_editions_and_second_launch(tmp_path):
    community = start(tmp_path, '--port', '0', FORKFRAME_EDITION='community')
    cloud = start(tmp_path, '--port', '0') if BUSINESS else None
    try:
        line = community.stdout.readline()
        assert '(community)' in line
        port = int(line.strip().split(':')[-1])
        assert json.loads(get(port, '/healthz')[1]) == {'ok': True, 'app': 'forkframe', 'edition': 'community'}
        status, html = get(port, '/')
        assert status == 200 and 'data-workspace' not in html.split('>', 2)[1]
        assert get(port, '/dashboard')[0] == 404
        assert get(port, '/project/' + '0' * 32)[0] == 404

        if cloud:
            line = cloud.stdout.readline()
            assert '(cloud)' in line
            cloud_port = int(line.strip().split(':')[-1])
            assert get(cloud_port, '/dashboard')[0] == 200
            assert 'data-workspace="1"' in get(cloud_port, '/start')[1]

        # Launching again on a busy Forkframe port reports the running instance and exits.
        again = start(tmp_path, '--port', str(port), FORKFRAME_EDITION='community')
        out, _ = again.communicate(timeout=20)
        assert again.returncode == 0 and 'already running' in out
    finally:
        for process in filter(None, (community, cloud)):
            process.terminate()
            process.wait()


def test_version():
    out = subprocess.run([sys.executable, '-m', 'forkframe', '--version'], env=dict(os.environ, PYTHONPATH=SRC),
                         capture_output=True, text=True, check=True).stdout
    assert out.startswith('forkframe ')
