/** Export: send the workflow and its files to the server, receive the result, record project runs. */
import { OUTPUTS, detached, label, rootOf, terminal } from '../graph/model';
import { toBlob } from '../render/canvas';
import { download, workspace } from '../shared/api';
import { reportable } from '../shared/report';
import { runWorkflow } from '../shared/run';
import { uploadable } from './files';
import { saveProject } from './project';
import { UPLOAD_LIMIT, say, serialize, slotOf, templateSample, useEditor } from './store';

const get = useEditor.getState;
const size = (n: number) => (n >= 1e6 ? (n / 1e6).toFixed(2) + ' MB' : Math.max(1, Math.round(n / 1e3)) + ' KB');
const set = useEditor.setState;

/** The template's sample or the sample image as a file, for a first run without files. */
async function sampleFile(): Promise<File> {
  const own = await templateSample();
  if (own) return own;
  const img = get().items['']?.img;
  const blob = img && (img as HTMLCanvasElement).getContext ? await toBlob(img as HTMLCanvasElement, 'image/png') : null;
  return new File([blob ?? new Blob()], 'Orbit.png', { type: 'image/png' });
}

/** Download a result and move the guide to its last step. */
export function deliver(blob: Blob, name: string) {
  const s = get();
  if (s.guideVisible) set({ guideStep: 3 });
  if (s.tracking) set({ exportBytes: blob.size });
  download(blob, name);
}

let stopper: AbortController | null = null;

/** Stop the export in progress; the server cancels the job. */
export function stopExport() {
  stopper?.abort();
}

async function exportRun() {
  const s = get(), g = s.graph;
  if (s.locked) return;
  const form = new FormData();
  form.append('graph', serialize());
  let total = 0;
  for (const src of g.nodes.filter((n) => n.type === 'src')) {
    const used = g.nodes.some((n) => terminal(n) && !detached(n, g) && rootOf(n, g) === src);
    if (!used) continue;
    let files = s.batches[slotOf(src)]?.files ?? [];
    if (!files.length) {
      if (src.id) return say('Choose files for ' + label(src));
      files = [await sampleFile()];
    }
    for (const f of files) {
      const upload = await uploadable(f);
      total += upload.size;
      form.append(src.id ? 'files:' + src.id : 'files', upload, upload.name);
    }
  }
  if (total > UPLOAD_LIMIT) return say('Upload up to 512 MiB per run · split the batch');
  set({ locked: true, badges: Object.fromEntries(g.nodes.map((n) => [n.id, '…'])) });
  say('Uploading…');
  try {
    stopper = new AbortController();
    const names = (id: number) => { const n = g.nodes.find((m) => m.id === id); return n ? label(n) : ''; };
    const result = await runWorkflow(form, say, false, { label: names, signal: stopper.signal });
    const badges: Record<number, string> = {};
    for (const n of g.nodes) {
      const r = result.report[n.id];
      badges[n.id] = !r ? '–' : r.done ? '✓ ' + r.done : r.skipped ? '– ' + r.skipped : '–';
    }
    const outs = g.nodes.filter((n) => OUTPUTS.includes(n.type)).map((n) => ({ id: n.id, name: label(n), done: result.report[n.id]?.done ?? 0 }));
    set({ badges, results: { blob: result.blob, name: result.name, count: result.count, input: total, outputs: outs } });
    deliver(result.blob, result.name);
    say(result.count + (result.count === 1 ? ' file' : ' files') + ' exported · ' + size(result.blob.size));
  } catch (e) {
    const node = (e as { node?: number }).node;
    set({ badges: node === undefined ? {} : { [node]: '!' } });
    const text = 'Export stopped · ' + (e as Error).message;
    set({ status: text, failure: reportable(e) ? text : '' });
  } finally {
    stopper = null;
    set({ locked: false });
  }
}

/** Export. In a saved project, save first and record the run. */
export async function exportProject() {
  const s = get();
  if (s.tracking || s.locked) return;
  if (!s.projectId) return exportRun();
  set({ tracking: true, exportBytes: 0 });
  let run: string | undefined;
  try {
    await saveProject();
    run = (await workspace<{ run: string }>('start', { id: s.projectId, version: get().version })).run;
    await exportRun();
  } catch (e) {
    say((e as Error).message);
  } finally {
    if (run) {
      try {
        const bytes = get().exportBytes;
        await workspace('finish', { id: s.projectId, run, status: bytes ? 'success' : 'failed', bytes });
      } catch {
        say('Could not update run history.');
      }
    }
    set({ tracking: false });
  }
}
