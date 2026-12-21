"""Automatic backups of a SQLite database: a gzipped snapshot next to it, optionally copied off-site.

    snapshot(db)         a consistent copy (SQLite's online backup API) in a `backups` folder next to
                         the database, named <stem>-YYYY-MM-DDTHHMMZ.sqlite3.gz; the newest 7 are kept.
    start(db, PREFIX)    a background thread: the first snapshot 5 minutes after start, then every 24 hours.

<PREFIX>_BACKUP=0 turns the thread off. With all four of <PREFIX>_BACKUP_S3_ENDPOINT (for Cloudflare R2
https://<account>.r2.cloudflarestorage.com), <PREFIX>_BACKUP_S3_BUCKET, <PREFIX>_BACKUP_S3_KEY_ID and
<PREFIX>_BACKUP_S3_SECRET set, each snapshot is also uploaded to <bucket>/<prefix>/<file name> with a
plain S3 PUT signed with AWS Signature Version 4 (standard library only). Delete old objects there with
a lifecycle rule. Failures are logged and never stop the server.
"""
import gzip
import hashlib
import hmac
import logging
import os
import shutil
import sqlite3
import threading
import time
import urllib.request
from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import quote, unquote, urlsplit

log = logging.getLogger('forkframe.backup')

SUFFIX = '.sqlite3.gz'
sleep = time.sleep  # the thread's wait, replaceable in tests


def wanted(prefix, default):
    """<PREFIX>_BACKUP: 1 turns backups on, 0 off; unset or anything else keeps the default."""
    value = os.getenv(f'{prefix}_BACKUP', '').strip()
    return {'1': True, '0': False}.get(value, default)


def snapshot(db_path, dest_dir=None, keep=7, now=None):
    """Write a consistent gzipped copy of the database and keep only the newest `keep`. Returns its path."""
    db_path = Path(db_path)
    if not db_path.is_file():
        raise FileNotFoundError(f'no database at {db_path}')
    dest = Path(dest_dir) if dest_dir else db_path.parent / 'backups'
    dest.mkdir(mode=0o700, parents=True, exist_ok=True)
    stamp = (now or datetime.now(timezone.utc)).strftime('%Y-%m-%dT%H%MZ')
    stem = db_path.name.split('.')[0]
    final = dest / f'{stem}-{stamp}{SUFFIX}'
    raw = dest / f'.{final.name}.copy'
    packed = dest / f'.{final.name}.part'
    try:
        # The online backup API copies a consistent state even while the server writes.
        with closing(sqlite3.connect(db_path, timeout=30)) as src, closing(sqlite3.connect(raw)) as out:
            src.backup(out)
        os.chmod(raw, 0o600)
        with open(raw, 'rb') as f, open(packed, 'wb') as g:
            os.chmod(packed, 0o600)
            with gzip.GzipFile(filename=final.name[:-3], mode='wb', fileobj=g, mtime=0) as z:
                shutil.copyfileobj(f, z, 1024 * 1024)
        os.replace(packed, final)
    finally:
        for leftover in (raw, packed):
            leftover.unlink(missing_ok=True)
    prune(dest, stem, keep)
    return final


def prune(dest, stem, keep):
    """Delete all but the newest `keep` snapshots of this database (the names sort by time)."""
    snaps = sorted(Path(dest).glob(f'{stem}-*{SUFFIX}'), reverse=True)
    for old in snaps[max(keep, 1):]:
        old.unlink(missing_ok=True)


def remote(prefix):
    """The off-site target from the environment, or None unless all four settings are there."""
    names = ('ENDPOINT', 'BUCKET', 'KEY_ID', 'SECRET')
    values = {n.lower(): os.getenv(f'{prefix}_BACKUP_S3_{n}', '').strip() for n in names}
    if not all(values.values()):
        return None
    values['endpoint'] = values['endpoint'].rstrip('/')
    if urlsplit(values['endpoint']).scheme != 'https':
        raise ValueError(f'{prefix}_BACKUP_S3_ENDPOINT must start with https://')
    return values


def _hmac(key, text):
    return hmac.new(key, text.encode(), hashlib.sha256).digest()


def sign(method, url, headers, payload_hash, key_id, secret, region, service, now):
    """AWS Signature Version 4. Returns the Authorization header for the request.

    headers: the headers that are sent and signed, without Host (taken from the URL); X-Amz-Date
    must be among them. payload_hash: hex SHA-256 of the body.
    """
    parts = urlsplit(url)
    def enc(text):
        return quote(unquote(text), safe='-_.~')
    path = '/'.join(enc(segment) for segment in (parts.path or '/').split('/'))
    query = '&'.join(sorted(f'{enc(k)}={enc(v)}' for k, _, v in (p.partition('=') for p in parts.query.split('&') if p)))
    signed = {'host': parts.netloc}
    signed.update({k.lower(): ' '.join(str(v).split()) for k, v in headers.items()})
    names = sorted(signed)
    canonical = '\n'.join([method, path, query, ''.join(f'{n}:{signed[n]}\n' for n in names),
                           ';'.join(names), payload_hash])
    day = now.strftime('%Y%m%d')
    scope = f'{day}/{region}/{service}/aws4_request'
    to_sign = '\n'.join(['AWS4-HMAC-SHA256', now.strftime('%Y%m%dT%H%M%SZ'), scope,
                         hashlib.sha256(canonical.encode()).hexdigest()])
    key = _hmac(_hmac(_hmac(_hmac(('AWS4' + secret).encode(), day), region), service), 'aws4_request')
    signature = hmac.new(key, to_sign.encode(), hashlib.sha256).hexdigest()
    return f'AWS4-HMAC-SHA256 Credential={key_id}/{scope}, SignedHeaders={";".join(names)}, Signature={signature}'


def upload(path, target, key, now=None, timeout=300):
    """PUT the file to <endpoint>/<bucket>/<key> (path-style, region auto). Raises on failure."""
    body = Path(path).read_bytes()
    now = now or datetime.now(timezone.utc)
    url = f"{target['endpoint']}/{quote(target['bucket'], safe='')}/{quote(key, safe='/-_.~')}"
    digest = hashlib.sha256(body).hexdigest()
    headers = {'Content-Type': 'application/gzip', 'x-amz-content-sha256': digest,
               'x-amz-date': now.strftime('%Y%m%dT%H%M%SZ')}
    headers['Authorization'] = sign('PUT', url, headers, digest, target['key_id'], target['secret'], 'auto', 's3', now)
    request = urllib.request.Request(url, data=body, method='PUT', headers=headers)
    with urllib.request.urlopen(request, timeout=timeout) as res:
        res.read()
    return url


def run(db_path, prefix, keep=7):
    """One backup: a snapshot, then the upload when it is set up. Returns (snapshot path, URL or None)."""
    path = snapshot(db_path, keep=keep)
    target = remote(prefix)
    url = upload(path, target, f'{prefix.lower()}/{path.name}') if target else None
    return path, url


def start(db_path, prefix, every_hours=24, first_minutes=5):
    """Back up in a daemon thread: first after `first_minutes`, then every `every_hours`.
    Returns the thread, or None when <PREFIX>_BACKUP=0."""
    if not wanted(prefix, True):
        return None

    def loop():
        wait = first_minutes * 60
        while True:
            sleep(wait)
            wait = every_hours * 3600
            try:
                path, url = run(db_path, prefix)
                print(f'Backup written: {path.name}' + (' and uploaded' if url else ''), flush=True)
            except Exception as exc:  # never take the server down; the message holds no secrets
                log.warning('Backup failed: %s %s', type(exc).__name__, exc)

    thread = threading.Thread(target=loop, name=f'{prefix.lower()}-backup', daemon=True)
    thread.start()
    return thread
