"""Error alerts (forkframe/alerts.py): what an alert holds, how often it is sent, and the 500 handler."""
import threading

from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient

from forkframe import alerts


class Clock:
    def __init__(self, now=1_800_000_000.0):
        self.now = now

    def __call__(self):
        return self.now


def boom(n=0):
    raise ZeroDivisionError(f'division by zero #{n}')


def caught(fn, *args):
    try:
        fn(*args)
    except Exception as exc:
        return exc


def make(clock=None, **kw):
    sent = []
    return alerts.Alerts(lambda subject, text: sent.append((subject, text)), service='Test', host='test.host',
                         clock=clock or Clock(), **kw), sent


def test_the_same_error_is_sent_once_an_hour_and_repeats_are_counted():
    clock = Clock()
    a, sent = make(clock)
    assert a.exception(caught(boom), 'GET', '/x', logged=True)
    assert not a.exception(caught(boom, 1), 'GET', '/x', logged=True)  # same type and place
    assert not a.exception(caught(boom, 2), 'GET', '/x', logged=True)
    assert a.exception(caught(int, 'nope'), 'GET', '/y', logged=True)  # another error goes out
    a.flush()
    assert len(sent) == 2 and 'Held back' in sent[1][1] and '2 x ZeroDivisionError' in sent[1][1]
    clock.now += 3601
    assert a.exception(caught(boom), 'GET', '/x', logged=True)
    a.flush()
    assert len(sent) == 3 and 'Held back' not in sent[2][1]


def test_at_most_twenty_a_day():
    clock = Clock()
    a, sent = make(clock)
    for n in range(25):
        a.problem(f'kind-{n}', 'Something broke', f'number {n}')
    a.flush()
    assert len(sent) == 20
    clock.now += 86400
    assert a.problem('kind-new', 'Something broke', 'next day')
    a.flush()
    assert len(sent) == 21 and 'Held back since the last alert (5)' in sent[-1][1]


def test_an_alert_holds_no_query_emails_or_secrets(monkeypatch):
    monkeypatch.setenv('FORKFRAME_SMTP_URL', 'smtps://api_token:hunter2hunter2@smtp.example.test:465')
    monkeypatch.setenv('PADDLE_API_KEY', 'pdl-test-key-value-123')
    a, sent = make()

    def fails():
        raise ValueError('lookup of buyer@acme.test failed with pdl-test-key-value-123 and hunter2hunter2 ' + 'x' * 2000)
    assert a.exception(caught(fails), 'POST', '/api/thing', logged=True)
    a.flush()
    subject, text = sent[0]
    assert subject == '[Test] ValueError in POST /api/thing'
    for leak in ('buyer@acme.test', 'pdl-test-key-value-123', 'hunter2hunter2'):
        assert leak not in subject + text
    assert '[email]' in text and '[secret]' in text
    assert 'Request: POST /api/thing' in text and 'Host:    test.host' in text and 'UTC' in text
    assert 'test_alerts.py' in text and 'Traceback' in text
    assert len(text) < alerts.MESSAGE_CHARS + alerts.TRACEBACK_CHARS + 1500


def test_sending_runs_elsewhere_and_never_raises():
    threads = []

    def broken(subject, text):
        threads.append(threading.current_thread())
        raise OSError('mail server down')
    a = alerts.Alerts(broken, clock=Clock())
    assert a.exception(caught(boom), logged=True)
    assert a.flush()
    assert threads and threads[0] is not threading.current_thread()


def app_with(send):
    app = FastAPI()

    @app.get('/boom')
    def explode(q: str = ''):
        boom()

    @app.get('/missing')
    def missing():
        raise HTTPException(404, 'Not here.')

    @app.get('/number')
    def number(n: int):
        return n

    a = alerts.install(app, alerts.Alerts(send, service='Test'))
    return TestClient(app, raise_server_exceptions=False), a


def test_unhandled_errors_answer_500_and_alert_once():
    sent = []
    client, a = app_with(lambda subject, text: sent.append((subject, text)))
    r = client.get('/boom?q=secret-query')
    assert r.status_code == 500 and r.text == 'Internal Server Error'
    a.flush()
    assert len(sent) == 1 and sent[0][0] == '[Test] ZeroDivisionError in GET /boom'
    assert 'secret-query' not in sent[0][1]
    assert client.get('/boom').status_code == 500
    # Client errors are not the server breaking.
    assert client.get('/missing').status_code == 404
    assert client.get('/number?n=abc').status_code == 422
    a.flush()
    assert len(sent) == 1


def test_without_a_recipient_errors_are_only_logged(caplog):
    client, a = app_with(None)
    assert client.get('/boom').status_code == 500
    assert not a.exception(caught(boom))
    assert 'no alert address' in caplog.text
