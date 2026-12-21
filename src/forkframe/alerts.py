"""Tell the owner when the server breaks: an email for an unhandled error, without any outside service.

Alerts(send) takes any `send(subject, text)`: Forkframe Cloud and the shop pass their own mail, and
without a recipient there is no sender and alerts are only logged.

What an alert holds: the exception's type and message (cut short), its traceback (capped), the
request's method and path (never the query string), the time and the host. Never request bodies,
headers, cookies or environment values; email addresses and the values of secret-looking settings
that turn up in a message are blanked.

Limits, per server process: one signature (exception type and innermost code location) at most once
an hour, at most 20 alerts a UTC day overall. The next alert that goes out counts what was held back.
Sending runs on a background thread, never on the request's, and never raises.
"""
import logging
import os
import queue
import re
import socket
import threading
import time
import traceback
from datetime import datetime, timezone
from urllib.parse import urlsplit

log = logging.getLogger('forkframe.alerts')

EVERY = 3600       # seconds before the same signature is emailed again
PER_DAY = 20       # alerts a UTC day, all signatures together
MESSAGE_CHARS = 500
TRACEBACK_CHARS = 8000
WAITING = 50       # alerts queued for sending; more are dropped (and logged)
KEPT = 500         # signatures remembered for held-back counts

EMAIL = re.compile(r'[^\s@<>()\[\]"\',;:]+(?::[^\s@]*)?@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+')
SECRET_NAME = re.compile(r'KEY|SECRET|TOKEN|PASS|SMTP|DSN|CREDENTIAL|LICENSE|AUTH|DATABASE_URL', re.I)


def _secrets():
    """Values of settings whose names look secret, and passwords inside URL settings."""
    out = set()
    for name, value in os.environ.items():
        if not SECRET_NAME.search(name) or len(value) < 8:
            continue
        out.add(value)
        if '://' in value:
            try:
                password = urlsplit(value).password
            except ValueError:
                password = None
            if password and len(password) >= 6:
                out.add(password)
    return sorted(out, key=len, reverse=True)


def scrub(text):
    """Blank email addresses and secret setting values in text."""
    for value in _secrets():
        text = text.replace(value, '[secret]')
    return EMAIL.sub('[email]', text)


def cap(text, limit, keep_end=False):
    if len(text) <= limit:
        return text
    return '…' + text[-limit:] if keep_end else text[:limit] + '…'


def location(exc):
    """The innermost code location of a traceback: 'package/file.py:12 in function'."""
    frames = traceback.extract_tb(exc.__traceback__)
    if not frames:
        return 'unknown location'
    frame = frames[-1]
    parts = frame.filename.replace('\\', '/').split('/')
    return f"{'/'.join(parts[-2:])}:{frame.lineno} in {frame.name}"


class Alerts:
    def __init__(self, send=None, service='Forkframe', host='', every=EVERY, per_day=PER_DAY, clock=time.time):
        self.send, self.service, self.every, self.per_day, self.clock = send, service, every, per_day, clock
        self.host = host or socket.gethostname()
        self._sent = {}    # signature -> when it was last emailed
        self._held = {}    # signature -> alerts held back since the last email
        self._day, self._today = '', 0
        self._lock = threading.Lock()
        self._queue = queue.Queue(WAITING)
        self._worker = None

    # ---------- What to report ----------

    def exception(self, exc, method='', path='', note='', logged=False):
        """Report an exception. method and path: the request's. logged: the server already logged the
        traceback (an unhandled error); otherwise it is logged here. True when an email was queued."""
        if not logged:
            log.error('%s', note or 'Error', exc_info=(type(exc), exc, exc.__traceback__))
        kind = type(exc).__qualname__
        where = location(exc)
        message = cap(scrub(' '.join(str(exc).split())), MESSAGE_CHARS) or '(no message)'
        trace = cap(scrub(''.join(traceback.format_exception(type(exc), exc, exc.__traceback__))), TRACEBACK_CHARS, keep_end=True)
        request = f'{method} {path}'.strip()
        subject = f'[{self.service}] {kind}' + (f' in {request}' if request else '')
        lines = [f'{self.service} had an error{" while answering " + request if request else ""}.', '']
        if note:
            lines += [note, '']
        lines += [f'Error:   {kind}: {message}', f'Where:   {where}']
        return self._report(f'{kind} at {where}', subject, lines, request, trace)

    def problem(self, kind, title, text, method='', path=''):
        """Report something that went wrong without an exception. kind is its signature for the limits."""
        request = f'{method} {path}'.strip()
        log.error('%s: %s', title, text)
        return self._report(kind, f'[{self.service}] {title}', [scrub(text)], request)

    # ---------- Limits and sending ----------

    def _report(self, signature, subject, lines, request='', trace=''):
        if self.send is None:
            log.warning('Alert not emailed (no alert address is set): %s', subject)
            return False
        with self._lock:
            now = self.clock()
            today = datetime.fromtimestamp(now, timezone.utc).strftime('%Y-%m-%d')
            if today != self._day:
                self._day, self._today = today, 0
            for key in [k for k, t in self._sent.items() if now - t >= self.every]:
                del self._sent[key]
            if signature in self._sent or self._today >= self.per_day:
                if signature in self._held or len(self._held) < KEPT:
                    self._held[signature] = self._held.get(signature, 0) + 1
                else:
                    self._held['(other errors)'] = self._held.get('(other errors)', 0) + 1
                return False
            self._sent[signature] = now
            self._today += 1
            held, self._held = self._held, {}
        when = datetime.fromtimestamp(now, timezone.utc).strftime('%Y-%m-%d %H:%M:%S UTC')
        body = list(lines)
        if request:
            body.append(f'Request: {request}')
        body += [f'Time:    {when}', f'Host:    {self.host}']
        if held:
            body += ['', f'Held back since the last alert ({sum(held.values())}):']
            body += [f'  {n} x {sig}' for sig, n in sorted(held.items(), key=lambda kv: -kv[1])]
        body += ['', f'At most one alert per error an hour and {self.per_day} a day are emailed; the server log has them all.']
        if trace:
            body += ['', trace.rstrip()]
        self._enqueue(subject, '\n'.join(body) + '\n')
        return True

    def _enqueue(self, subject, text):
        try:
            self._queue.put_nowait((subject, text))
        except queue.Full:
            log.warning('Alert dropped, too many waiting: %s', subject)
            return
        with self._lock:
            if self._worker is None or not self._worker.is_alive():
                self._worker = threading.Thread(target=self._work, name='forkframe-alerts', daemon=True)
                self._worker.start()

    def _work(self):
        while True:
            subject, text = self._queue.get()
            try:
                if self.send(subject, text) is False:
                    log.warning('Alert not sent: %s', subject)
            except Exception as exc:  # a broken mail setup must never break the server
                log.warning('Alert not sent: %s (%s: %s)', subject, type(exc).__name__, cap(scrub(str(exc)), 200))
            finally:
                self._queue.task_done()

    def flush(self, timeout=10):
        """Wait until queued alerts are sent (tests, shutdown). True when none are left."""
        deadline = time.monotonic() + timeout
        while self._queue.unfinished_tasks and time.monotonic() < deadline:
            time.sleep(0.01)
        return not self._queue.unfinished_tasks


def install(app, alerts):
    """Answer unhandled errors of a Starlette/FastAPI app with the usual 500, and report them.

    HTTPException and validation errors are answered before this and never reach it."""
    from starlette.responses import PlainTextResponse

    app.state.alerts = alerts

    async def unhandled(request, exc):
        # Starlette raises the exception again after this answer, so the server logs its traceback.
        alerts.exception(exc, request.method, request.url.path, logged=True)
        return PlainTextResponse('Internal Server Error', status_code=500)

    app.add_exception_handler(Exception, unhandled)
    return alerts
