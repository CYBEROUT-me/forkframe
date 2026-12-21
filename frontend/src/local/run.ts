/** The browser's stand-in for a server job: the same form in, the same result out (shared/run.ts postRun). */
import type { Graph } from '../graph/types';
import { describe, type RunResult } from '../shared/run';
import { Run, RunError } from './engine';

export async function localRun(form: FormData, progress: (text: string) => void, single = false,
  { label, signal }: { label?: (node: number) => string; signal?: AbortSignal } = {}): Promise<RunResult> {
  const graph = JSON.parse(String(form.get('graph'))) as Graph;
  const sources = new Map<number, File[]>();
  for (const [key, value] of form.entries()) {
    if (!(value instanceof File) || (key !== 'files' && !key.startsWith('files:'))) continue;
    const id = key === 'files' ? 0 : Number(key.slice(6));
    sources.set(id, [...(sources.get(id) ?? []), value]);
  }
  progress('Starting…');
  try {
    const run = new Run(graph, sources, {
      signal,
      progress: (p) => progress(describe({ status: 'running', progress: p }, label)),
    });
    return await run.start(single);
  } catch (err) {
    if (err instanceof RunError) throw Object.assign(Error(err.message), { node: err.node });
    console.error(err);
    throw Error('This browser could not run the workflow. Try another browser, or Forkframe on your computer.');
  }
}
