"""API keys and saved workflows, kept in the server's SQLite database.

Keys are shown once when created; only their SHA-256 hash is stored. A saved
workflow is a graph under a short name that scripts run with
POST /api/v2/workflows/<name>/run.
"""
import hashlib
import hmac
import json
import re
import secrets
import sqlite3
import time
from contextlib import closing

from . import config
from .graph import validate

SCHEMA = """
CREATE TABLE IF NOT EXISTS api_keys(
 name TEXT PRIMARY KEY, hash TEXT UNIQUE NOT NULL, created INTEGER NOT NULL, used INTEGER);
CREATE TABLE IF NOT EXISTS workflows(
 name TEXT PRIMARY KEY, graph TEXT NOT NULL, updated INTEGER NOT NULL);
"""
NAME = re.compile(r'[a-z0-9][a-z0-9-]{0,39}')
PREFIX = 'ffk_'


def connect():
    config.DB.parent.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(config.DB, timeout=10)
    db.row_factory = sqlite3.Row
    db.executescript(SCHEMA)
    return db


def valid_name(name):
    return isinstance(name, str) and NAME.fullmatch(name) is not None


def _hash(key):
    return hashlib.sha256(key.encode()).hexdigest()


# ---------- API keys ----------

def add_key(name):
    """Create a key and return it. It cannot be shown again."""
    if not valid_name(name):
        raise ValueError('Use 1 to 40 lowercase letters, digits and dashes for the key name.')
    key = PREFIX + secrets.token_urlsafe(30)
    with closing(connect()) as db, db:
        try:
            db.execute('INSERT INTO api_keys(name, hash, created) VALUES(?,?,?)', (name, _hash(key), int(time.time())))
        except sqlite3.IntegrityError:
            raise ValueError(f'A key named {name} exists. Remove it first or choose another name.')
    return key


def keys():
    with closing(connect()) as db:
        return [dict(r) for r in db.execute('SELECT name, created, used FROM api_keys ORDER BY name')]


def remove_key(name):
    with closing(connect()) as db, db:
        return db.execute('DELETE FROM api_keys WHERE name=?', (name,)).rowcount > 0


def check_key(key):
    """The name of the key, or None when it is unknown or revoked."""
    if not isinstance(key, str) or not key.startswith(PREFIX) or len(key) > 100:
        return None
    digest = _hash(key)
    with closing(connect()) as db, db:
        row = db.execute('SELECT name, hash, used FROM api_keys WHERE hash=?', (digest,)).fetchone()
        if row is None or not hmac.compare_digest(row['hash'], digest):
            return None
        now = int(time.time())
        if not row['used'] or now - row['used'] > 60:
            db.execute('UPDATE api_keys SET used=? WHERE name=?', (now, row['name']))
        return row['name']


# ---------- Workflows ----------

def save_workflow(name, graph):
    if not valid_name(name):
        raise ValueError('Use 1 to 40 lowercase letters, digits and dashes for the workflow name.')
    graph = validate(graph)
    with closing(connect()) as db, db:
        db.execute('INSERT INTO workflows(name, graph, updated) VALUES(?,?,?) '
                   'ON CONFLICT(name) DO UPDATE SET graph=excluded.graph, updated=excluded.updated',
                   (name, json.dumps(graph, separators=(',', ':')), int(time.time())))
    return graph


def workflow(name):
    if not valid_name(name):
        return None
    with closing(connect()) as db:
        row = db.execute('SELECT graph FROM workflows WHERE name=?', (name,)).fetchone()
    return json.loads(row['graph']) if row else None


def workflows():
    with closing(connect()) as db:
        rows = db.execute('SELECT name, graph, updated FROM workflows ORDER BY name').fetchall()
    return [{'name': r['name'], 'title': json.loads(r['graph']).get('name', ''), 'updated': r['updated']} for r in rows]


def remove_workflow(name):
    with closing(connect()) as db, db:
        return db.execute('DELETE FROM workflows WHERE name=?', (name,)).rowcount > 0
