"""Runtime configuration shared by the local launcher and private preview."""
import base64
import hmac
import os
from pathlib import Path
from urllib.parse import urlsplit

RAILWAY = bool(os.getenv('RAILWAY_ENVIRONMENT_ID') or os.getenv('RAILWAY_PROJECT_ID'))
PORT = int(os.getenv('PORT', '8765'))
HOST = os.getenv('HOST', '0.0.0.0' if RAILWAY else '127.0.0.1')
DOMAIN = os.getenv('RAILWAY_PUBLIC_DOMAIN', '')
ORIGIN = os.getenv('FORKFRAME_ORIGIN', '').rstrip('/') or ('https://' + DOMAIN if DOMAIN else '')
PASSWORD = os.getenv('FORKFRAME_PREVIEW_PASSWORD', '')
# Largest upload for one workflow run, all files together.
UPLOAD_LIMIT = int(os.getenv('FORKFRAME_UPLOAD_MB', '512')) * 1024**2

# SQLite database for API keys, saved workflows and the paid workspace.
DB = Path(os.getenv('FORKFRAME_DB') or Path(os.getenv('RAILWAY_VOLUME_MOUNT_PATH') or Path.home() / '.forkframe') / 'forkframe.sqlite3')
# Jobs: how many run at once, how many may wait, and the limits of each one.
WORKERS = max(1, int(os.getenv('FORKFRAME_WORKERS', '2')))
QUEUE = max(1, int(os.getenv('FORKFRAME_QUEUE', '50')))
JOB_MINUTES = float(os.getenv('FORKFRAME_JOB_MINUTES', '30'))
# Files of one job worked on at the same time (threads in the job's process, sharing its memory limit).
JOB_THREADS = max(1, int(os.getenv('FORKFRAME_JOB_THREADS', '0')) or min(os.cpu_count() or 1, 16))
# Address space of one job process on Linux and macOS, FFmpeg included. 0 turns the limit off.
JOB_MEMORY_MB = int(os.getenv('FORKFRAME_JOB_MEMORY_MB', '8192'))
# Finished results can be downloaded for this long, then they are deleted.
RESULT_MINUTES = float(os.getenv('FORKFRAME_RESULT_MINUTES', '30'))
# Behind a reverse proxy, take the caller's address from X-Forwarded-For (audit log).
TRUST_PROXY = os.getenv('FORKFRAME_TRUST_PROXY', '1' if RAILWAY else '') == '1'
# Job folders are created here (default: the system temporary folder).
JOBS_ROOT = os.getenv('FORKFRAME_JOBS_DIR', '')


def check_config(organization=False):
    """Refuse settings that would leave a reachable server open. organization: a license puts every
    page behind sign-in, so the preview password is neither needed nor wanted there."""
    if RAILWAY and not ORIGIN:
        raise RuntimeError('Generate a Railway domain or set FORKFRAME_ORIGIN.')
    if RAILWAY and os.getenv('RAILWAY_VOLUME_MOUNT_PATH') != '/data':
        raise RuntimeError('Attach a Railway volume at /data before starting.')
    if ORIGIN:
        url = urlsplit(ORIGIN)
        if url.scheme != 'https' or not url.hostname or url.username or url.path or url.query or url.fragment:
            raise RuntimeError('FORKFRAME_ORIGIN must be a single HTTPS origin.')
    if (RAILWAY or ORIGIN) and not organization and len(PASSWORD) < 16:
        raise RuntimeError('Set FORKFRAME_PREVIEW_PASSWORD to at least 16 random characters.')


def workspace_origin(headers, port):
    """Workspace calls must come from the configured origin, or from localhost on this port."""
    host = headers.get('Host', '')
    origin = headers.get('Origin', '')
    if ORIGIN:
        return host == urlsplit(ORIGIN).netloc and origin == ORIGIN
    return host in (f'localhost:{port}', f'127.0.0.1:{port}') and origin == 'http://' + host


def preview_allowed(authorization):
    """Without a preview password everything is open; otherwise require HTTP Basic auth."""
    if not PASSWORD:
        return True
    expected = 'Basic ' + base64.b64encode(('forkframe:' + PASSWORD).encode()).decode()
    return hmac.compare_digest(authorization.encode(), expected.encode())
