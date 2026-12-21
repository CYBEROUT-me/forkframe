"""Backups (forkframe/backup.py): snapshots, pruning, the R2 upload and its AWS Signature V4."""
import gzip
import hashlib
import sqlite3
import threading
import urllib.error
from contextlib import closing
from datetime import datetime, timedelta, timezone

import pytest

from forkframe import backup

EMPTY = hashlib.sha256(b'').hexdigest()
R2 = {'FORKFRAME_BACKUP_S3_ENDPOINT': 'https://acc123.r2.cloudflarestorage.com/',
      'FORKFRAME_BACKUP_S3_BUCKET': 'forkframe-backups',
      'FORKFRAME_BACKUP_S3_KEY_ID': 'test-key-id',
      'FORKFRAME_BACKUP_S3_SECRET': 'test-secret-value'}


@pytest.fixture
def db(tmp_path):
    path = tmp_path / 'data' / 'forkframe.sqlite3'
    path.parent.mkdir()
    with closing(sqlite3.connect(path)) as con:
        con.execute('PRAGMA journal_mode=WAL')
        con.execute('CREATE TABLE t(x TEXT)')
        con.executemany('INSERT INTO t VALUES (?)', [('a',), ('b',)])
        con.commit()
    return path


@pytest.fixture
def no_r2(monkeypatch):
    for name in R2:
        monkeypatch.delenv(name, raising=False)


def rows(snap, tmp_path):
    raw = tmp_path / 'restored.sqlite3'
    raw.write_bytes(gzip.decompress(snap.read_bytes()))
    with closing(sqlite3.connect(raw)) as con:
        assert con.execute('PRAGMA integrity_check').fetchone() == ('ok',)
        return [r[0] for r in con.execute('SELECT x FROM t ORDER BY x')]


def test_snapshot_is_a_valid_database_with_the_data(db, tmp_path):
    # An open connection with uncommitted-to-file WAL data: the snapshot still holds it.
    with closing(sqlite3.connect(db)) as con:
        con.execute("INSERT INTO t VALUES ('c')")
        con.commit()
        snap = backup.snapshot(db, now=datetime(2026, 12, 21, 3, 7, tzinfo=timezone.utc))
    assert snap == db.parent / 'backups' / 'forkframe-2026-12-21T0307Z.sqlite3.gz'
    assert rows(snap, tmp_path) == ['a', 'b', 'c']
    assert [p.name for p in snap.parent.iterdir()] == [snap.name]  # no temporary files left


def test_snapshot_keeps_the_newest(db, tmp_path):
    dest = tmp_path / 'elsewhere'
    start = datetime(2026, 1, 1, tzinfo=timezone.utc)
    for day in range(10):
        backup.snapshot(db, dest, keep=7, now=start + timedelta(days=day))
    (dest / 'other-2020-01-01T0000Z.sqlite3.gz').write_bytes(b'')  # another database's: untouched
    backup.snapshot(db, dest, keep=3, now=start + timedelta(days=10))
    names = sorted(p.name for p in dest.iterdir())
    assert names == ['forkframe-2026-01-09T0000Z.sqlite3.gz', 'forkframe-2026-01-10T0000Z.sqlite3.gz',
                     'forkframe-2026-01-11T0000Z.sqlite3.gz', 'other-2020-01-01T0000Z.sqlite3.gz']


def test_snapshot_of_a_missing_database(tmp_path):
    with pytest.raises(FileNotFoundError):
        backup.snapshot(tmp_path / 'none.sqlite3')
    assert not (tmp_path / 'none.sqlite3').exists() and not (tmp_path / 'backups').exists()


def test_signature_v4_s3_get_object_example():
    """The "GET Object" example of the S3 docs (Signature Version 4, header-based auth)."""
    now = datetime(2013, 5, 24, tzinfo=timezone.utc)
    headers = {'Range': 'bytes=0-9', 'x-amz-content-sha256': EMPTY, 'x-amz-date': '20130524T000000Z'}
    auth = backup.sign('GET', 'https://examplebucket.s3.amazonaws.com/test.txt', headers, EMPTY,
                       'AKIAIOSFODNN7EXAMPLE', 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY', 'us-east-1', 's3', now)
    assert auth == ('AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, '
                    'SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, '
                    'Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41')


def test_signature_v4_test_suite_get_vanilla():
    now = datetime(2015, 8, 30, 12, 36, tzinfo=timezone.utc)
    auth = backup.sign('GET', 'https://example.amazonaws.com/', {'X-Amz-Date': '20150830T123600Z'}, EMPTY,
                       'AKIDEXAMPLE', 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY', 'us-east-1', 'service', now)
    assert auth.endswith('SignedHeaders=host;x-amz-date, '
                         'Signature=5fa00fa31553b73ebf1942676e86291e8372ff2a2260956d9b8aae1d763fbf31')


def test_remote_needs_all_four(monkeypatch, no_r2):
    assert backup.remote('FORKFRAME') is None
    for name, value in R2.items():
        monkeypatch.setenv(name, value)
    assert backup.remote('FORKFRAME') == {'endpoint': 'https://acc123.r2.cloudflarestorage.com', 'bucket': 'forkframe-backups',
                                          'key_id': 'test-key-id', 'secret': 'test-secret-value'}
    monkeypatch.delenv('FORKFRAME_BACKUP_S3_SECRET')
    assert backup.remote('FORKFRAME') is None
    monkeypatch.setenv('FORKFRAME_BACKUP_S3_SECRET', 'x')
    monkeypatch.setenv('FORKFRAME_BACKUP_S3_ENDPOINT', 'http://plain.example')
    with pytest.raises(ValueError, match='https'):
        backup.remote('FORKFRAME')


def test_run_uploads_to_r2(db, monkeypatch, no_r2):
    for name, value in R2.items():
        monkeypatch.setenv(name, value)
    sent = []

    class Answer:
        def __enter__(self):
            return self

        def __exit__(self, *exc):
            return False

        def read(self):
            return b''

    def urlopen(request, timeout=None):
        sent.append(request)
        return Answer()

    monkeypatch.setattr(backup.urllib.request, 'urlopen', urlopen)
    path, url = backup.run(db, 'FORKFRAME')
    (request,) = sent
    assert url == request.full_url == f'https://acc123.r2.cloudflarestorage.com/forkframe-backups/forkframe/{path.name}'
    assert request.get_method() == 'PUT' and request.data == path.read_bytes()
    headers = {k.lower(): v for k, v in request.header_items()}
    assert headers['x-amz-content-sha256'] == hashlib.sha256(path.read_bytes()).hexdigest()
    date = headers['x-amz-date']
    assert len(date) == 16 and date.endswith('Z')
    auth = headers['authorization']
    assert auth.startswith(f'AWS4-HMAC-SHA256 Credential=test-key-id/{date[:8]}/auto/s3/aws4_request, '
                           'SignedHeaders=content-type;host;x-amz-content-sha256;x-amz-date, Signature=')
    assert 'test-secret-value' not in auth
    # The same signer, given the same request, gives the same signature.
    now = datetime.strptime(date, '%Y%m%dT%H%M%SZ').replace(tzinfo=timezone.utc)
    signed = {'Content-Type': 'application/gzip', 'x-amz-content-sha256': headers['x-amz-content-sha256'], 'x-amz-date': date}
    assert auth == backup.sign('PUT', url, signed, headers['x-amz-content-sha256'], 'test-key-id', 'test-secret-value',
                               'auto', 's3', now)


def test_run_without_r2_only_writes(db, monkeypatch, no_r2):
    monkeypatch.setattr(backup.urllib.request, 'urlopen', lambda *a, **k: pytest.fail('no upload without settings'))
    path, url = backup.run(db, 'FORKFRAME')
    assert url is None and path.is_file()


def test_wanted(monkeypatch):
    monkeypatch.delenv('X_BACKUP', raising=False)
    assert backup.wanted('X', True) and not backup.wanted('X', False)
    monkeypatch.setenv('X_BACKUP', '0')
    assert not backup.wanted('X', True)
    monkeypatch.setenv('X_BACKUP', '1')
    assert backup.wanted('X', False)


def test_thread_survives_failures_and_logs_no_secret(db, monkeypatch, caplog, no_r2):
    for name, value in R2.items():
        monkeypatch.setenv(name, value)

    def refuse(request, timeout=None):
        raise urllib.error.HTTPError(request.full_url, 403, 'Forbidden', {}, None)

    monkeypatch.setattr(backup.urllib.request, 'urlopen', refuse)
    sleeps = []
    done = threading.Event()

    def sleep(seconds):
        sleeps.append(seconds)
        if len(sleeps) > 2:
            done.set()
            threading.Event().wait()  # park the thread for good

    monkeypatch.setattr(backup, 'sleep', sleep)
    thread = backup.start(db, 'FORKFRAME')
    assert thread.daemon and done.wait(5)
    assert sleeps == [300, 86400, 86400] and thread.is_alive()
    failures = [r.getMessage() for r in caplog.records if r.name == 'forkframe.backup']
    assert failures == ['Backup failed: HTTPError HTTP Error 403: Forbidden'] * 2
    assert list((db.parent / 'backups').glob('*.gz'))  # the local snapshot is there all the same


def test_thread_is_off_with_backup_0(tmp_path, monkeypatch):
    monkeypatch.setenv('FORKFRAME_BACKUP', '0')
    assert backup.start(tmp_path / 'x.sqlite3', 'FORKFRAME') is None


def test_self_hosted_servers_back_up_only_when_asked(monkeypatch):
    from forkframe import config
    from forkframe.app import create_app
    monkeypatch.setattr(config, 'CLOUD', False)
    monkeypatch.delenv('FORKFRAME_LICENSE', raising=False)
    monkeypatch.delenv('FORKFRAME_BACKUP', raising=False)
    assert create_app().state.backup is None
    monkeypatch.setenv('FORKFRAME_BACKUP', '1')
    assert create_app().state.backup == config.DB
