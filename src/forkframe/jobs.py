"""Workflow jobs: a queue, worker threads and one separate process per job.

A job process can be stopped at any moment (cancel, time limit) and a file that
crashes a decoder only ends its own job. On Linux and macOS the process also gets
a memory limit and its own process group, so FFmpeg stops with it.

Files: each job has a folder under the jobs root. Inputs are deleted when the job
ends; a result is kept for RESULT_MINUTES, then deleted. Jobs live in memory and
the jobs root is removed when the server stops, so nothing survives a restart.
"""
import multiprocessing
import os
import secrets
import shutil
import signal
import subprocess
import tempfile
import threading
import time
from collections import deque
from dataclasses import dataclass, field
from pathlib import Path

from . import config

ACTIVE = ('queued', 'running')


class Busy(Exception):
    """The queue is full."""


@dataclass
class Job:
    id: str
    folder: Path
    graph: dict
    sources: dict
    single: bool
    by: str
    actor: str = ''
    ip: str = ''
    label: str = ''
    created: float = field(default_factory=time.time)
    status: str = 'queued'
    started: float | None = None
    finished: float | None = None
    progress: dict = field(default_factory=dict)
    error: str = ''
    node: int | None = None
    code: int = 0
    result: dict | None = None
    cancel: bool = False
    # Limits a hosted service may set per job: minutes (0: FORKFRAME_JOB_MINUTES), the message when
    # they run out, and a priority (higher starts first; equal priorities keep their order).
    minutes: float = 0
    note: str = ''
    priority: int = 0
    ended: threading.Event = field(default_factory=threading.Event)

    def public(self, position=None):
        """The job as the API shows it."""
        body = {'id': self.id, 'status': self.status, 'created': round(self.created * 1000),
                'started': self.started and round(self.started * 1000),
                'finished': self.finished and round(self.finished * 1000), 'progress': self.progress}
        if position is not None:
            body['position'] = position
        if self.status == 'failed':
            body.update(error=self.error, node=self.node)
        if self.result:
            body['result'] = {k: self.result[k] for k in ('name', 'mime', 'size', 'count', 'report')}
            body['expires'] = round((self.finished + config.RESULT_MINUTES * 60) * 1000)
        return body


def limit_memory(memory_mb):
    """Cap the job's address space where the OS allows it.

    macOS refuses RLIMIT_AS values above its own hard limit (and often any change at all),
    so the cap is clamped to the hard limit and skipped when the OS says no: a job without
    a memory cap is better than every job failing before it starts.
    """
    import resource
    limit = memory_mb * 1024**2
    try:
        _, hard = resource.getrlimit(resource.RLIMIT_AS)
        if hard != resource.RLIM_INFINITY:
            limit = min(limit, hard)
        resource.setrlimit(resource.RLIMIT_AS, (limit, hard))
    except (ValueError, OSError):
        pass


def _child(folder, graph, sources, single, conn, memory_mb):
    """Runs in the job process: one workflow, then a message with the result or the error."""
    if os.name != 'nt':
        os.setpgrp()
        if memory_mb:
            limit_memory(memory_mb)
    # Tools on files from anyone: no secrets, no data folder, no other jobs (sandbox.py).
    from . import sandbox
    sandbox.scrub_env()
    scratch = Path(folder) / 'tmp'
    scratch.mkdir(exist_ok=True)
    os.environ['TMPDIR'] = os.environ['TMP'] = os.environ['TEMP'] = str(scratch)
    tempfile.tempdir = None
    sandbox.confine(folder, [config.DB.parent, Path(folder).parent])
    from . import engine
    from .graph import Invalid
    try:
        result = engine.run(graph, sources, Path(folder) / 'work', single, lambda p: conn.send(('progress', p)), config.JOB_THREADS)
        conn.send(('done', {'path': str(result.path), 'name': result.name, 'mime': result.mime,
                            'size': result.path.stat().st_size, 'count': result.count,
                            'report': {str(k): v for k, v in result.report.items()}}))
    except Invalid as exc:
        conn.send(('failed', {'code': 400, 'error': str(exc), 'node': exc.node}))
    except FileNotFoundError:
        conn.send(('failed', {'code': 503, 'error': 'Install FFmpeg and ffprobe on PATH for video and audio.'}))
    except subprocess.TimeoutExpired:
        conn.send(('failed', {'code': 504, 'error': 'A render exceeded ten minutes.'}))
    except MemoryError:
        conn.send(('failed', {'code': 400, 'error': 'This job needs more memory than the server allows. Split the batch.'}))
    except Exception:  # anything else is a bug or a broken file; the message stays generic
        conn.send(('failed', {'code': 500, 'error': 'The job failed. Check the files and try again.'}))
    finally:
        conn.close()


class Queue:
    """Jobs waiting and running on this server."""

    def __init__(self, workers=None, size=None, on_end=None):
        self.on_end = on_end  # called with each job that ends, outside the lock
        self.workers = workers or config.WORKERS
        self.size = size or config.QUEUE
        self.jobs: dict[str, Job] = {}
        self.waiting: deque[Job] = deque()
        self.lock = threading.Condition()
        self.root: Path | None = None
        self.threads: list[threading.Thread] = []
        self.stopping = False
        self.halt = threading.Event()

    # ---------- Folders ----------

    def folder(self):
        """A new empty folder for a job's uploads, inside this server's jobs root."""
        with self.lock:
            if self.root is None:
                base = Path(config.JOBS_ROOT) if config.JOBS_ROOT else None
                if base:
                    base.mkdir(parents=True, exist_ok=True)
                self.root = Path(tempfile.mkdtemp(prefix='forkframe-jobs-', dir=base))
            path = self.root / secrets.token_hex(8)
        path.mkdir()
        return path

    # ---------- Submitting ----------

    def submit(self, folder, graph, sources, single=False, by='browser', actor='', ip='', label='', minutes=0, note='', priority=0):
        with self.lock:
            if sum(j.status in ACTIVE for j in self.jobs.values()) >= self.size + self.workers:
                raise Busy()
            job = Job(secrets.token_urlsafe(16), Path(folder), graph, sources, single, by, actor, ip, label,
                      minutes=minutes, note=note, priority=priority)
            self.jobs[job.id] = job
            self.waiting.append(job)
            self.start()
            self.lock.notify()
        return job

    def get(self, job_id):
        with self.lock:
            return self.jobs.get(job_id)

    def position(self, job):
        """1 for the next job to start, None once it runs."""
        with self.lock:
            if job not in self.waiting:
                return None
            return sorted(self.waiting, key=lambda j: -j.priority).index(job) + 1

    def active(self, by):
        """How many jobs of this caller wait or run."""
        with self.lock:
            return sum(j.by == by and j.status in ACTIVE for j in self.jobs.values())

    def cancel(self, job):
        """Stop a job and delete its files. A finished job is just deleted."""
        with self.lock:
            waiting = job in self.waiting
            if waiting:
                self.waiting.remove(job)
                self.end(job, 'cancelled')
            elif job.status == 'running':
                job.cancel = True
                return
            self.jobs.pop(job.id, None)
        shutil.rmtree(job.folder, ignore_errors=True)
        if waiting:
            self.tell(job)

    def tell(self, job):
        if self.on_end:
            try:
                self.on_end(job)
            except Exception:  # a broken listener must not stop the worker
                pass

    # ---------- Workers ----------

    def start(self):
        """Start the worker threads and the cleaner on first use."""
        if self.threads:
            return
        for i in range(self.workers):
            thread = threading.Thread(target=self.work, name=f'forkframe-worker-{i}', daemon=True)
            thread.start()
            self.threads.append(thread)
        thread = threading.Thread(target=self.clean, name='forkframe-cleaner', daemon=True)
        thread.start()
        self.threads.append(thread)

    def work(self):
        while True:
            with self.lock:
                while not self.waiting and not self.stopping:
                    self.lock.wait()
                if self.stopping:
                    return
                job = max(self.waiting, key=lambda j: j.priority)  # the first of the highest priority
                self.waiting.remove(job)
                job.status, job.started = 'running', time.time()
            self.execute(job)

    def execute(self, job):
        ctx = multiprocessing.get_context('spawn')
        receive, send = ctx.Pipe(duplex=False)
        sources = {k: [(name, str(path)) for name, path in v] for k, v in job.sources.items()}
        process = ctx.Process(target=_child, daemon=True, name='forkframe-job',
                              args=(str(job.folder), job.graph, sources, job.single, send, config.JOB_MEMORY_MB))
        process.start()
        send.close()
        deadline = job.started + self.limit(job) * 60
        outcome = None
        try:
            while outcome is None:
                if receive.poll(0.1):
                    try:
                        kind, body = receive.recv()
                    except (EOFError, OSError):
                        break
                    if kind == 'progress':
                        job.progress = body
                    else:
                        outcome = (kind, body)
                elif not process.is_alive():
                    break
                if job.cancel or time.time() > deadline or self.stopping:
                    break
        finally:
            if outcome is None:
                self.kill(process)
            process.join(5)
            receive.close()
        self.finish(job, outcome)

    @staticmethod
    def limit(job):
        """Minutes this job may run."""
        return min(job.minutes, config.JOB_MINUTES) if job.minutes else config.JOB_MINUTES

    @staticmethod
    def kill(process):
        try:
            if os.name != 'nt':
                os.killpg(process.pid, signal.SIGKILL)  # FFmpeg runs in the job's group
            else:  # the whole tree, FFmpeg included
                subprocess.run(['taskkill', '/T', '/F', '/PID', str(process.pid)], capture_output=True,
                               timeout=10, creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
        except (ProcessLookupError, PermissionError, OSError, subprocess.TimeoutExpired):
            pass
        if process.is_alive():
            process.kill()

    def finish(self, job, outcome):
        shutil.rmtree(job.folder / 'inputs', ignore_errors=True)
        if outcome and outcome[0] == 'done':
            job.result = outcome[1]
            status = 'done'
        elif job.cancel:
            status = 'cancelled'
        elif outcome:
            job.code, job.error, job.node = outcome[1]['code'], outcome[1]['error'], outcome[1].get('node')
            status = 'failed'
        elif time.time() > job.started + self.limit(job) * 60:
            job.code = 504
            job.error = job.note or f'The job ran longer than {self.limit(job):g} minutes and was stopped.'
            status = 'failed'
        else:
            job.code, job.error = 500, 'The job stopped unexpectedly. The files may be damaged or too large.'
            status = 'failed'
        with self.lock:
            self.end(job, status)
            if status != 'done':
                if job.cancel:
                    self.jobs.pop(job.id, None)
                shutil.rmtree(job.folder / 'work', ignore_errors=True)
        if job.cancel:
            shutil.rmtree(job.folder, ignore_errors=True)
        self.tell(job)

    @staticmethod
    def end(job, status):
        job.status, job.finished = status, time.time()
        job.ended.set()

    # ---------- Cleaning ----------

    def clean(self):
        """Delete results and failed jobs once they expire."""
        while not self.halt.wait(15):
            self.expire()

    def expire(self, now=None):
        now = now or time.time()
        with self.lock:
            old = [j for j in self.jobs.values()
                   if j.status not in ACTIVE and j.finished and now - j.finished > config.RESULT_MINUTES * 60]
            for job in old:
                self.jobs.pop(job.id, None)
        for job in old:
            shutil.rmtree(job.folder, ignore_errors=True)

    def forget(self, job):
        """Delete a finished job right away (after /api/v2/run sent its result)."""
        with self.lock:
            self.jobs.pop(job.id, None)
        shutil.rmtree(job.folder, ignore_errors=True)

    def stop(self):
        """Stop the workers, end running jobs and remove every job folder."""
        with self.lock:
            self.stopping = True
            self.halt.set()
            for job in self.waiting:
                self.end(job, 'cancelled')
            self.waiting.clear()
            self.lock.notify_all()
        for thread in self.threads:
            thread.join(10)
        if self.root:
            shutil.rmtree(self.root, ignore_errors=True)
