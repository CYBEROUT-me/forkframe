/** Run a workflow on the server as a job: upload, wait in the queue, download the result. */

export type Report = Record<string, { done: number; skipped: number }>;
export interface RunResult { blob: Blob; name: string; count: number; report: Report }

interface Job {
  id: string;
  url: string;
  status: 'queued' | 'running' | 'done' | 'failed' | 'cancelled';
  position?: number;
  progress: { node?: number; files?: number };
  error?: string;
  node?: number;
  result?: { name: string; count: number; report: Report };
}

const POLL_MS = 400;

function failure(message: string, node?: number) {
  return Object.assign(Error(message), { node });
}

/** Upload the form and create the job. Rejects with the server's message. */
function upload(form: FormData, progress: (text: string) => void, single: boolean): Promise<Job> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/v2/jobs' + (single ? '?single=1' : ''));
    xhr.responseType = 'json';
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable && e.loaded < e.total) progress('Uploading ' + Math.round((e.loaded / e.total) * 100) + '%…');
    };
    xhr.onload = () => {
      const body = xhr.response ?? {};
      if (xhr.status !== 202) return reject(failure(body.error || 'The server could not run this workflow (' + xhr.status + ')', body.node ?? undefined));
      resolve(body as Job);
    };
    xhr.onerror = () => reject(failure('Connection to the server lost'));
    xhr.send(form);
  });
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** What the job is doing, in a few words. */
export function describe(job: Pick<Job, 'status' | 'position' | 'progress'>, label?: (node: number) => string) {
  if (job.status === 'queued') return job.position && job.position > 1 ? 'Waiting in the queue · ' + (job.position - 1) + ' ahead…' : 'Starting…';
  const files = job.progress.files ?? 0;
  const step = job.progress.node !== undefined && label ? label(job.progress.node) : '';
  return 'Processing' + (step ? ' · ' + step : '') + (files ? ' · ' + files + (files === 1 ? ' file' : ' files') + ' ready' : '') + '…';
}

/**
 * Run a workflow and return its result. progress gets short status texts; label names a node
 * for them. Aborting the signal cancels the job on the server. Rejects with the server's
 * message and, for a node that failed, its id in error.node.
 */
export async function postRun(form: FormData, progress: (text: string) => void, single = false,
  { label, signal }: { label?: (node: number) => string; signal?: AbortSignal } = {}): Promise<RunResult> {
  let job = await upload(form, progress, single);
  const remove = () => fetch(job.url, { method: 'DELETE', keepalive: true }).catch(() => undefined);
  try {
    while (job.status === 'queued' || job.status === 'running') {
      progress(describe(job, label));
      if (signal?.aborted) throw failure('Cancelled');
      await sleep(POLL_MS);
      const res = await fetch(job.url, { cache: 'no-store' });
      if (!res.ok) throw failure('The job was lost on the server (' + res.status + ')');
      job = await res.json();
    }
    if (job.status === 'failed') throw failure(job.error || 'The job failed', job.node ?? undefined);
    if (job.status !== 'done' || !job.result) throw failure('The job was cancelled');
    progress('Downloading…');
    const res = await fetch(job.url + '/result', { cache: 'no-store' });
    if (!res.ok) throw failure('Could not download the result (' + res.status + ')');
    return { blob: await res.blob(), name: job.result.name, count: job.result.count, report: job.result.report };
  } finally {
    remove();
  }
}
