/** Image workers, one per core (at most six): jobs wait in line and run on the first free worker. */
import type { ImageJob, Reply } from './worker';

export class JobError extends Error {
  constructor(message: string, readonly user: boolean) {
    super(message);
  }
}

type Waiting = { job: ImageJob; resolve: (v: Reply) => void };

export class Pool {
  private idle: Worker[] = [];
  private all: Worker[] = [];
  private queue: Waiting[] = [];
  private calls = new Map<number, { done: (v: Reply) => void; worker: Worker }>();
  private serial = 0;
  private closed = false;
  readonly size: number;

  constructor(size = Math.min(6, Math.max(1, (navigator.hardwareConcurrency || 2) - 1))) {
    this.size = size;
  }

  private spawn() {
    const w = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
    w.onmessage = (e: MessageEvent<Reply>) => {
      const call = this.calls.get(e.data.id);
      this.calls.delete(e.data.id);
      call?.done(e.data);
      this.release(w);
    };
    w.onerror = (e) => {
      // A crashed worker (out of memory, say) fails its job and is replaced on demand.
      e.preventDefault();
      for (const [id, call] of this.calls) {
        if (call.worker !== w) continue;
        this.calls.delete(id);
        call.done({ id, ok: false, error: 'Worker failed', user: false });
      }
      w.terminate();
      this.all = this.all.filter((x) => x !== w);
      this.idle = this.idle.filter((x) => x !== w);
      const next = this.queue.shift();
      if (next) this.send(this.spawn(), next);
    };
    this.all.push(w);
    return w;
  }

  private release(w: Worker) {
    const next = this.queue.shift();
    if (next) this.send(w, next);
    else this.idle.push(w);
  }

  private send(w: Worker, { job, resolve }: Waiting) {
    const id = ++this.serial;
    this.calls.set(id, { done: resolve, worker: w });
    w.postMessage({ id, job });
  }

  /** The result of a job; rejects with a JobError. */
  async run<T extends Blob | [number, number]>(job: ImageJob): Promise<T> {
    if (this.closed) throw new JobError('Cancelled', true);
    const reply = await new Promise<Reply>((resolve) => {
      const w = this.idle.pop() ?? (this.all.length < this.size ? this.spawn() : null);
      if (w) this.send(w, { job, resolve });
      else this.queue.push({ job, resolve });
    });
    if (!reply.ok) throw new JobError(reply.error, reply.user);
    return reply.value as T;
  }

  /** Stop every worker; jobs in progress are dropped. */
  close() {
    this.closed = true;
    for (const w of this.all) w.terminate();
    for (const [id, call] of this.calls) call.done({ id, ok: false, error: 'Cancelled', user: true });
    for (const { resolve } of this.queue) resolve({ id: 0, ok: false, error: 'Cancelled', user: true });
    this.calls.clear();
    this.queue = [];
    this.all = this.idle = [];
  }
}
