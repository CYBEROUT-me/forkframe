"""HTTP API and pages (FastAPI). Processing lives in forkframe.ops; paid workspace in forkframe_ee."""
import asyncio
import io
import json
import os
import shutil
import subprocess
import tempfile
import zipfile
from contextlib import asynccontextmanager
from html import escape
from pathlib import Path
from urllib.parse import quote, urlsplit

from fastapi import FastAPI, Request
from fastapi.exception_handlers import http_exception_handler
from fastapi.responses import FileResponse, JSONResponse, RedirectResponse, Response
from fastapi.staticfiles import StaticFiles
from PIL import Image
from starlette.background import BackgroundTask
from starlette.concurrency import run_in_threadpool

from . import alerts, audit, backup, config, jobs, sandbox, store
from .headers import SecurityHeaders
from .graph import Invalid, validate
from .ops import files, media
from .ops.images import render

# Built by `npm run build` in frontend/ (see README). Not stored in git.
STATIC = Path(__file__).with_name('static')
HTML = 'text/html; charset=utf-8'
# Unknown pages, for browsers; the API and machines keep their JSON 404.
NOT_FOUND = '''<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Not found · Forkframe</title><meta name="robots" content="noindex"><link rel="icon" href="/favicon.svg" type="image/svg+xml">
<style>:root{--bg:#f3f1ec;--text:#24221e;--muted:#6b675e;--accent:#c23f1b;color-scheme:light dark}
@media(prefers-color-scheme:dark){:root{--bg:#151412;--text:#ebe7de;--muted:#a39d91;--accent:#ef6a40}}
body{margin:0;background:var(--bg);color:var(--text);font:16px/1.6 ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif}
main{width:min(680px,90%);margin:56px auto 80px}h1{font:500 38px/1.2 ui-serif,Georgia,serif;letter-spacing:-.01em;margin:0 0 8px}
p{color:var(--muted)}.lead{font-size:19px;color:var(--text)}a{color:var(--accent)}</style>
<main><h1>Not here</h1><p class="lead">This page does not exist.</p><p><a href="{home}">Go to the Forkframe home page</a></p></main></html>'''
MACHINE_PATHS = ('/api/', '/workspace/', '/webhooks/')


def wants_page(request):
    """A browser asking for a page, not the API or a script."""
    return 'text/html' in request.headers.get('Accept', '') and not request.url.path.startswith(MACHINE_PATHS)


def load_edition():
    """Return the forkframe_ee module when it is installed and not disabled."""
    if os.getenv('FORKFRAME_EDITION', '').lower() == 'community':
        return None
    try:
        import forkframe_ee
    except ImportError:
        return None
    return forkframe_ee


EE = load_edition()
EDITION = 'cloud' if EE else 'community'


class Refused(Exception):
    """An invalid workflow: {"error", "node"} with status 400."""

    def __init__(self, invalid):
        super().__init__(str(invalid))
        self.node = invalid.node


class Fail(Exception):
    """An error the client sees as {"error": message} with this status."""

    def __init__(self, status, message):
        super().__init__(message)
        self.status = status
        self.message = message


def explain(exc, fallback, limit=120):
    """Show ValueError texts written for users; hide anything else behind the fallback."""
    text = str(exc)
    if type(exc) is ValueError and text and len(text) < limit and text.isascii() and text.isprintable():
        return text
    return fallback


def recipe(request):
    try:
        return json.loads(request.headers['X-Recipe'])
    except (KeyError, ValueError):
        raise Fail(400, 'Send the recipe as JSON in the X-Recipe header.')


async def read_body(request, limit, too_big):
    """Read the whole body, refusing anything without a length or above the limit."""
    size = request.headers.get('Content-Length', '')
    if not size.isdigit() or not 0 < int(size) <= limit:
        raise Fail(413, too_big)
    body = await request.body()
    if len(body) != int(size):
        raise Fail(400, 'Upload interrupted.')
    return body


async def save_body(request, path, limit, too_big):
    """Stream a large upload to disk without holding it in memory."""
    size = request.headers.get('Content-Length', '')
    if not size.isdigit() or not 0 < int(size) <= limit:
        raise Fail(413, too_big)
    written = 0
    with path.open('wb') as out:
        async for chunk in request.stream():
            written += len(chunk)
            if written > limit:
                raise Fail(413, too_big)
            out.write(chunk)
    if written != int(size):
        raise Fail(400, 'Upload interrupted.')


def page(path):
    """Read an HTML page and tell its scripts whether workspace features exist."""
    if not path.is_file():
        return Response('The Forkframe frontend is not built. Run: npm --prefix frontend ci && npm --prefix frontend run build',
                        status_code=503, media_type='text/plain; charset=utf-8')
    html = path.read_bytes()
    if EE:
        html = html.replace(b'<html', b'<html data-workspace="1"', 1)
    return Response(html, media_type=HTML)


def client_ip(request):
    """The caller's address. Behind a proxy (FORKFRAME_TRUST_PROXY) the last X-Forwarded-For entry:
    the one the proxy added. Earlier entries come from the caller, who can write anything there."""
    if config.TRUST_PROXY:
        forwarded = request.headers.get('X-Forwarded-For', '').split(',')[-1].strip()
        if forwarded:
            return forwarded[:64]
    return request.client.host if request.client else ''


def actor(request):
    return getattr(request.state, 'actor', 'anonymous')


# Roles of organization mode, lowest first. Without one (community, personal) all is allowed.
RANK = {'member': 0, 'editor': 1, 'admin': 2}


def need(request, role):
    have = getattr(request.state, 'role', None)
    if have is not None and RANK.get(have, -1) < RANK[role]:
        raise Fail(403, f'Your role cannot do this. Ask for the {role} role.')


# Paths that answer without a session in organization mode. /workspace checks sessions itself.
OPEN = ('/healthz', '/dashboard', '/workspace/', '/auth/', '/assets/', '/favicon')


def ended(job):
    """Audit the end of a job: counts and sizes, never file names."""
    detail = {'job': job.id[:8], 'seconds': round((job.finished or 0) - (job.started or job.created), 1)}
    if job.result:
        detail.update(files=job.result['count'], bytes=job.result['size'])
    if job.error:
        detail['error'] = job.error
    audit.record(job.actor or 'anonymous', 'job.' + job.status, job.label, job.ip, **detail)


def create_app():
    organization = None
    cloud = None
    if EE:
        EE.setup()  # license, single sign-on, database; RuntimeError for bad settings
        organization = EE.org if EE.org.active() else None
        cloud = EE.cloud if EE.cloud.ON else None  # the hosted service: accounts, plans, minutes
    listeners = [ended]  # editions add more: webhooks, automations
    if cloud:
        listeners.append(cloud.job_ended)

    def job_ended(job):
        for listener in listeners:
            try:
                listener(job)
            except Exception:  # one broken listener must not hide the job from the others
                pass

    sandbox.protect_server()  # job processes may not read this one's environment or memory
    if cloud:
        print(sandbox.describe(), flush=True)
    queue = jobs.Queue(on_end=job_ended)

    @asynccontextmanager
    async def lifespan(app):
        for start in app.state.starters:
            start()
        yield
        for stop in app.state.stoppers:
            stop()
        queue.stop()  # end running jobs and remove every job folder

    app = FastAPI(title='Forkframe', docs_url=None, redoc_url=None, openapi_url=None, lifespan=lifespan)
    app.add_middleware(SecurityHeaders, https=config.ORIGIN.startswith('https://'),
                       head_paths=('/', '/healthz', '/start', '/dashboard', '/index.html'))
    app.state.queue = queue
    app.state.job_listeners = listeners
    # Unhandled errors answer 500 and, on Forkframe Cloud with FORKFRAME_ALERT_EMAIL, email the owner.
    alerts.install(app, alerts.Alerts(cloud.alert_sender() if cloud else None,
                                      service='Forkframe Cloud' if cloud else 'Forkframe',
                                      host=urlsplit(config.ORIGIN).hostname or ''))
    app.state.starters, app.state.stoppers = [], []
    # The database to back up (backup.py): always in Cloud, on a self-hosted server with FORKFRAME_BACKUP=1.
    # Only the serve command starts the thread (cli.main), so apps made by tests never write or upload backups.
    app.state.backup = config.DB if backup.wanted('FORKFRAME', bool(cloud)) else None

    @app.exception_handler(Fail)
    async def failed(request, exc):
        return JSONResponse({'error': exc.message}, status_code=exc.status)

    @app.exception_handler(Refused)
    async def refused(request, exc):
        return JSONResponse({'error': str(exc), 'node': exc.node}, status_code=400)

    @app.exception_handler(404)
    async def not_found(request, exc):
        if not wants_page(request):
            return await http_exception_handler(request, exc)
        home = config.SITE_ORIGIN + '/' if cloud else '/start'
        return Response(NOT_FOUND.replace('{home}', escape(home)), status_code=404, media_type=HTML)

    @app.middleware('http')
    async def access(request, call_next):
        """API keys (Bearer), the server password (Basic) and, in organization mode, a signed-in member.

        Without a password or organization mode the server is open, as a local tool should be.
        """
        authorization = request.headers.get('Authorization', '')
        path = request.url.path
        request.state.role = None
        if cloud and path.startswith('/api/'):
            return await cloud_access(request, call_next)
        if authorization.startswith('Bearer '):
            name = await run_in_threadpool(store.check_key, authorization[7:].strip())
            if name is None:
                return JSONResponse({'error': 'Unknown or revoked API key.'}, status_code=401)
            request.state.caller = request.state.actor = 'key:' + name
            if organization:
                request.state.role = 'editor'
            return await call_next(request)
        if path != '/healthz' and not config.preview_allowed(authorization):
            return Response(status_code=401, headers={'WWW-Authenticate': 'Basic realm="Forkframe", charset="UTF-8"'})
        if organization and not path.startswith(OPEN):
            user = await run_in_threadpool(organization.authenticate, request.headers.get('Cookie', ''))
            if user is None:
                if path.startswith('/api/'):
                    return JSONResponse({'error': 'Sign in again to continue.'}, status_code=401)
                target = path + ('?' + request.url.query if request.url.query else '')
                return RedirectResponse('/dashboard?next=' + quote(target, safe=''), status_code=303)
            request.state.caller = f"user:{user['id']}"
            request.state.actor = user['email']
            request.state.role = user['role']
        return await call_next(request)

    async def cloud_access(request, call_next):
        """Forkframe Cloud: every API call needs a signed-in account; previews count their minutes."""
        path = request.url.path
        if request.headers.get('Authorization', '').startswith('Bearer '):
            return JSONResponse({'error': 'API keys are not available in Forkframe Cloud yet.'}, status_code=401)
        if path.startswith('/api/v2/workflows'):
            return JSONResponse({'error': 'Saved workflows live in your Forkframe Cloud projects.'}, status_code=404)
        user = await run_in_threadpool(cloud.user_for, request.headers.get('Cookie', ''))
        if user is None:
            return JSONResponse({'error': 'Sign in to Forkframe Cloud to run this.', 'signin': True}, status_code=401)
        request.state.caller = f"user:{user['id']}"
        request.state.actor = user['email']
        request.state.cloud_user = user
        if not path.startswith('/api/v1/'):
            return await call_next(request)
        try:
            size = int(request.headers.get('Content-Length') or 0)
            cloud.admit(user, size, 0, preview=True)
        except cloud.Refusal as exc:
            return JSONResponse({'error': exc.args[1]}, status_code=exc.args[0])
        started = asyncio.get_running_loop().time()
        try:
            return await call_next(request)
        finally:
            await run_in_threadpool(cloud.record, user['id'], asyncio.get_running_loop().time() - started, 0)

    def admit(request):
        """The queue's limits for this caller's next job (Forkframe Cloud); Fail when it may not run."""
        user = getattr(request.state, 'cloud_user', None)
        if not cloud or user is None:
            return {}
        size = request.headers.get('Content-Length', '')
        try:
            return cloud.admit(user, int(size) if size.isdigit() else 0, queue.active(request.state.caller))
        except cloud.Refusal as exc:
            raise Fail(exc.args[0], exc.args[1])

    @app.get('/healthz')
    def health():
        return {'ok': True, 'app': 'forkframe', 'edition': EDITION}

    @app.get('/')
    @app.get('/index.html')
    def editor():
        # Forkframe Cloud has no pages of its own but the dashboard: the editor is the website's.
        if cloud:
            return RedirectResponse(config.SITE_ORIGIN + '/editor', status_code=302)
        return page(STATIC / 'editor.html')

    @app.get('/start')
    def start():
        if cloud:
            return RedirectResponse(config.SITE_ORIGIN + '/', status_code=302)
        return page(STATIC / 'start.html')

    # Quick convert became quick actions on the home page.
    @app.get('/media')
    def quick_convert():
        return RedirectResponse('/start', status_code=301)

    # Tab and home-screen icons (frontend/public), here and on Forkframe Cloud.
    def icon_file(path):
        return lambda: FileResponse(path, headers={'Cache-Control': 'public, max-age=86400'})
    for icon in ('favicon.ico', 'favicon.svg', 'apple-touch-icon.png'):
        app.add_api_route('/' + icon, icon_file(STATIC / icon), methods=['GET', 'HEAD'], include_in_schema=False)

    # Hashed file names: browsers may keep them for a year.
    app.mount('/assets', StaticFiles(directory=STATIC / 'assets', check_dir=False), name='assets')

    @app.middleware('http')
    async def cache_assets(request, call_next):
        response = await call_next(request)
        if request.url.path.startswith('/assets/') and response.status_code == 200:
            response.headers['Cache-Control'] = 'public, max-age=31536000, immutable'
        return response

    # ---------- Workflow jobs ----------
    # Uploads are multipart: a graph field (the workflow JSON, not for saved workflows) and the
    # files of source 0 as "files" (other sources as "files:<id>"). Every run is a job in the
    # queue, in its own process. /api/v2/run waits for the result; /api/v2/jobs returns at once.

    async def upload(request, graph=None):
        """Save the upload into a new job folder. Returns (folder, graph, sources)."""
        size = request.headers.get('Content-Length', '')
        limit_mb = config.UPLOAD_LIMIT // 1024**2
        if not size.isdigit() or int(size) > config.UPLOAD_LIMIT + 1024**2:
            raise Fail(413, f'Upload up to {limit_mb} MiB per run.')
        folder = queue.folder()
        try:
            try:
                form = await request.form(max_files=files.COUNT, max_fields=4)
            except Exception:
                raise Fail(400, 'Send multipart form data with up to 500 files.')
            if graph is None:
                try:
                    graph = json.loads(form.get('graph') or '')
                except (TypeError, ValueError):
                    raise Fail(400, 'Send the workflow JSON in the graph field.')
            try:
                graph = validate(graph)
            except Invalid as exc:
                raise Refused(exc)
            sources = {}
            inbox = folder / 'inputs'
            inbox.mkdir()
            for i, (key, item) in enumerate(form.multi_items()):
                if key == 'graph':
                    continue
                source = key.split(':', 1)[1] if ':' in key else '0'
                if not (key == 'files' or key.startswith('files:')) or not source.isdigit() or isinstance(item, str):
                    raise Fail(400, 'Send files as "files" or "files:<source id>".')
                name = files.clean(Path(item.filename or 'file').name)
                path = inbox / f'{i}-{name}'
                with path.open('wb') as out:
                    await run_in_threadpool(shutil.copyfileobj, item.file, out)
                sources.setdefault(int(source), []).append((name, path))
            await form.close()
            return folder, graph, sources
        except BaseException:
            shutil.rmtree(folder, ignore_errors=True)
            raise

    def enqueue(request, folder, graph, sources, label='', limits=None):
        label = label or str(graph.get('name') or 'Workflow')[:80]
        try:
            job = queue.submit(folder, graph, sources, request.query_params.get('single') == '1',
                               getattr(request.state, 'caller', 'browser'), actor(request), client_ip(request), label,
                               **(limits or {}))
        except jobs.Busy:
            shutil.rmtree(folder, ignore_errors=True)
            raise Fail(503, 'The queue is full. Try again in a minute.')
        inputs = [path for items in sources.values() for _, path in items]
        audit.record(actor(request), 'job.start', label, client_ip(request), job=job.id[:8], files=len(inputs),
                     bytes=sum(p.stat().st_size for p in inputs))
        return job

    def status(job, code=200):
        body = job.public(queue.position(job))
        body['url'] = f'/api/v2/jobs/{job.id}'
        return JSONResponse(body, status_code=code, headers={'Cache-Control': 'no-store', 'Location': body['url']})

    def outcome(job, background=None):
        """The result file of a finished job, or its error as JSON."""
        if job.status == 'done':
            headers = {'X-Forkframe-Report': json.dumps(job.result['report'], separators=(',', ':')),
                       'X-Forkframe-Count': str(job.result['count'])}
            return FileResponse(job.result['path'], media_type=job.result['mime'], filename=job.result['name'],
                                headers=headers, background=background)
        if job.status == 'failed':
            body = {'error': job.error}
            if job.node is not None:
                body['node'] = job.node
            return JSONResponse(body, status_code=job.code or 500, background=background)
        return JSONResponse({'error': 'The job was cancelled.'}, status_code=409, background=background)

    async def wait(request, job):
        """Wait for a job; stop it when the client goes away."""
        while not job.ended.is_set():
            if await request.is_disconnected():
                queue.cancel(job)
                return None
            await asyncio.sleep(0.1)
        return job

    async def run_and_wait(request, graph=None, label=''):
        limits = admit(request)
        job = enqueue(request, *await upload(request, graph), label=label, limits=limits)
        if await wait(request, job) is None:
            return Response(status_code=499)
        return outcome(job, BackgroundTask(queue.forget, job))

    @app.post('/api/v2/run')
    async def run_graph(request: Request):
        return await run_and_wait(request)

    @app.post('/api/v2/jobs')
    async def create_job(request: Request):
        limits = admit(request)
        return status(enqueue(request, *await upload(request), limits=limits), 202)

    def find_job(request, job_id):
        """A job made with an API key or by a signed-in member is visible to that caller only."""
        job = queue.get(job_id)
        if job is None or (job.by != 'browser' and job.by != getattr(request.state, 'caller', '')):
            raise Fail(404, 'No such job. Results are deleted after a while.')
        return job

    @app.get('/api/v2/jobs/{job_id}')
    def job_status(job_id: str, request: Request):
        return status(find_job(request, job_id))

    @app.get('/api/v2/jobs/{job_id}/result')
    def job_result(job_id: str, request: Request):
        job = find_job(request, job_id)
        if job.status in jobs.ACTIVE:
            raise Fail(409, 'The job is not finished yet.')
        return outcome(job)

    @app.delete('/api/v2/jobs/{job_id}')
    def delete_job(job_id: str, request: Request):
        queue.cancel(find_job(request, job_id))
        return Response(status_code=204)

    # ---------- Saved workflows ----------

    def saved(name):
        graph = store.workflow(name)
        if graph is None:
            raise Fail(404, 'No saved workflow with this name.')
        return graph

    @app.get('/api/v2/workflows')
    def list_workflows():
        return JSONResponse(store.workflows(), headers={'Cache-Control': 'no-store'})

    @app.get('/api/v2/workflows/{name}')
    def get_workflow(name: str):
        return JSONResponse(saved(name), headers={'Cache-Control': 'no-store'})

    @app.put('/api/v2/workflows/{name}')
    async def put_workflow(name: str, request: Request):
        need(request, 'editor')
        try:
            graph = json.loads(await read_body(request, 1024**2, 'Send a workflow up to 1 MiB.'))
            await run_in_threadpool(store.save_workflow, name, graph)
        except Invalid as exc:
            raise Refused(exc)
        except ValueError as exc:
            raise Fail(400, explain(exc, 'Send the workflow JSON.'))
        audit.record(actor(request), 'workflow.save', name, client_ip(request))
        return {'name': name, 'run': f'/api/v2/workflows/{name}/run', 'jobs': f'/api/v2/workflows/{name}/jobs'}

    @app.delete('/api/v2/workflows/{name}')
    def delete_workflow(name: str, request: Request):
        need(request, 'editor')
        if not store.remove_workflow(name):
            raise Fail(404, 'No saved workflow with this name.')
        audit.record(actor(request), 'workflow.delete', name, client_ip(request))
        return Response(status_code=204)

    @app.post('/api/v2/workflows/{name}/run')
    async def run_workflow(name: str, request: Request):
        return await run_and_wait(request, saved(name), 'workflow:' + name)

    @app.post('/api/v2/workflows/{name}/jobs')
    async def workflow_job(name: str, request: Request):
        return status(enqueue(request, *await upload(request, saved(name)), label='workflow:' + name), 202)

    # Images: one source image, a list of outputs, a ZIP back.
    @app.post('/api/v1/run')
    async def run_images(request: Request):
        data = await read_body(request, 32_000_000, 'Choose an image up to 32 MB.')
        jobs = recipe(request)
        return Response(await image_job(data, jobs), media_type='application/zip')

    # One image in, the same image in another format out (HEIC to PNG, PNG to AVIF or GIF).
    @app.post('/api/v1/convert')
    async def convert(request: Request):
        data = await read_body(request, 32_000_000, 'Choose an image up to 32 MB.')
        wanted = recipe(request)
        if not isinstance(wanted, dict) or set(wanted) != {'fmt', 'q'}:
            raise Fail(400, 'Send {"fmt": ..., "q": ...} in X-Recipe.')
        result = await image_job(data, [dict(wanted, steps=[])])
        with zipfile.ZipFile(io.BytesIO(result)) as archive:
            return Response(archive.read(archive.namelist()[0]), media_type='image/' + wanted['fmt'])

    async def image_job(data, jobs):
        try:
            return await run_in_threadpool(render, data, jobs)
        except (ValueError, TypeError, KeyError, OSError, Image.DecompressionBombError, SyntaxError, RecursionError):
            raise Fail(400, 'Invalid image or recipe.')

    # Video and audio previews: FFmpeg on a temporary copy, at most two renders at a time.
    # The editor probes tracks and reads frames here; /api/v1/media converts one file.
    @app.post('/api/v1/tracks')
    async def tracks(request: Request):
        return await media_job(request, 'tracks')

    @app.post('/api/v1/media')
    async def media_render(request: Request):
        return await media_job(request, 'media')

    async def media_job(request, kind):
        # Bodies are read before any recipe error so clients always receive the response.
        if not media.slots.acquire(blocking=False):
            raise Fail(503, 'Two renders are already running.')
        folder = Path(tempfile.mkdtemp(prefix='forkframe-'))
        cleanup = BackgroundTask(shutil.rmtree, folder, ignore_errors=True)
        handed_off = False  # once a response owns the folder, it deletes it after sending
        try:
            src = folder / 'input'
            await save_body(request, src, media.limit, 'Choose a file up to 256 MiB.')
            jobs = recipe(request)
            if kind == 'tracks':
                result = await run_in_threadpool(media.probe_tracks, src)
                handed_off = True
                return JSONResponse(result, background=cleanup)
            dest, mime = await run_in_threadpool(media.render_media, src, jobs, folder)
            handed_off = True
            return FileResponse(dest, media_type=mime, background=cleanup)
        except FileNotFoundError:
            raise Fail(503, 'Install FFmpeg and ffprobe on PATH.')
        except subprocess.TimeoutExpired:
            raise Fail(504, 'Render exceeded ten minutes.')
        except (ValueError, TypeError, KeyError, RecursionError) as exc:
            raise Fail(400, explain(exc, 'Invalid media request.'))
        finally:
            media.slots.release()
            if not handed_off:
                shutil.rmtree(folder, ignore_errors=True)

    if EE:
        EE.mount(app, page, client_ip)

    if config.SITE_ORIGIN:
        @app.middleware('http')
        async def site_calls(request, call_next):
            """The website (FORKFRAME_SITE) calls this server from its own origin, with cookies.
            Added last, so it answers preflights before any other check and marks every answer."""
            if request.headers.get('Origin') != config.SITE_ORIGIN:
                return await call_next(request)
            allow = {'Access-Control-Allow-Origin': config.SITE_ORIGIN, 'Access-Control-Allow-Credentials': 'true', 'Vary': 'Origin'}
            if request.method == 'OPTIONS':
                return Response(status_code=204, headers={
                    **allow, 'Access-Control-Allow-Methods': 'GET, POST, DELETE',
                    'Access-Control-Allow-Headers': 'Content-Type, X-Forkframe, X-Recipe', 'Access-Control-Max-Age': '600'})
            response = await call_next(request)
            response.headers.update(allow)
            response.headers['Access-Control-Expose-Headers'] = 'Content-Disposition, Location, X-Forkframe-Report, X-Forkframe-Count'
            return response

    return app
