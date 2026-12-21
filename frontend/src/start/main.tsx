import { StrictMode, useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import '../shared/base.css';
import './start.css';
import { fileMedia, uploadable } from '../editor/files';
import { download } from '../shared/api';
import { giveHandoff } from '../shared/handoff';
import { runWorkflow } from '../shared/run';
import { LINKS, PATHS, SITE } from '../shared/site';
import { Icon } from '../shared/ui';
import { actions, actionsFor, grouped, initialValues, type Action, type FileInfo, type Values } from './actions';
import { serverStep } from '../local/support';
import { formatLabel, kb } from './format';
import { addRecent, clearRecent, loadRecent, type Recent } from './history';
import { inspect, type Facts } from './inspect';
import { carriesFiles, filesFromClipboard, filesFromDrop, MAX_FILES, merge, move, orders, sortFiles, tooMuch, wanted, resultFiles, type Order } from './files';
import { Chooser, modKey, Panel } from './Operations';
import { FileList, Preview } from './Preview';
import { ResultView, type Outcome } from './Result';
import { adjustSteps, imagePlan, noAdjust, withSteps, type Adjust } from './live';
import { LiveImage, PagePicker, Timeline } from './Stage';
import { RecentRuns } from './Recent';
import { TopBar } from '../shared/TopBar';
import { reportable } from '../shared/report';
import { MacTeaser } from './Mac';

const groups = {
  Images: ['#8a72c9', 'M3 4H21V20H3Z M3 17L9 11L13 15L16 12L21 17 M15 8h1'],
  Video: ['#3f86c7', 'M2 5H15V19H2Z M15 10L22 6V18L15 14'],
  Audio: ['#2f9c8a', 'M3 11V13 M7 7V17 M12 3V21 M17 7V17 M21 10V14'],
  PDF: ['#c9533a', 'M5 2H14L19 7V22H5Z M14 2V7H19 M8 12H16 M8 16H14'],
  Documents: ['#4f9a66', 'M3 4H21V20H3Z M3 9H21 M3 14H21 M9 4V20 M15 4V20'],
  Files: ['#b9852b', 'M3 5H10L12 8H21V20H3Z M3 10H21'],
  Privacy: ['#5f8f3c', 'M12 3L20 6V12C20 16 16.5 19.5 12 21C7.5 19.5 4 16 4 12V6Z M9 12L11 14L15 10'],
} as const;
type Group = keyof typeof groups;

const abilities: [Group, string][] = [
  ['Images', 'Convert, resize, compress, watermark; turn and tune by hand'],
  ['Video', 'Trim on a timeline, convert, make a GIF, grab a frame'],
  ['Audio', 'Trim, convert, even out loudness'],
  ['PDF', 'Merge, split, pick and order pages, compress, pages to images'],
  ['Documents', 'Office files to PDF, tables between CSV, Excel and JSON, plain text'],
  ['Privacy', 'Remove metadata, redact personal data, hide faces, searchable scans'],
  ['Files', 'Extract ZIPs, put files in one, number and rename'],
];

const presets: [string, Group, string, string, string][] = [
  ['social', 'Images', 'Resize for social ads', 'Make three center crops from each image.', 'JPEG + WebP + PNG'],
  ['web', 'Images', 'Prepare images for the web', 'Export a lightweight WebP and a square thumbnail.', 'WebP + JPEG'],
  ['video', 'Video', 'Make a video cover', 'Pick a frame and extract the soundtrack if present.', 'WebP + MP3'],
  ['convert', 'Video', 'Convert video', 'Turn MOV, MKV or AVI into MP4 that plays everywhere.', 'MP4'],
  ['trim', 'Video', 'Trim a clip', 'Keep a part of a video between two times.', 'MP4'],
  ['audio', 'Audio', 'Convert audio to MP3', 'Trim a clip and adjust its volume before export.', 'MP3'],
  ['merge', 'PDF', 'Merge documents', 'Sort PDFs by filename and combine their pages.', 'One PDF'],
  ['split', 'PDF', 'Split a PDF', 'Save every page as a separate numbered document.', 'PDF per page'],
  ['pages', 'PDF', 'PDF pages to images', 'Save every page as a JPEG at document resolution.', 'JPEG per page'],
  ['book', 'PDF', 'Make a photo booklet', 'Combine JPEG, PNG, WebP, GIF, AVIF or HEIC images in filename order.', 'One PDF'],
  ['scans', 'Privacy', 'Make scans searchable', 'Read the text in scans and photos and save searchable PDFs.', 'PDF'],
  ['redact', 'Privacy', 'Redact personal data', 'Black out emails, phone and card numbers, and names you choose.', 'Same files'],
  ['faces', 'Privacy', 'Hide faces', 'Blur or pixelate the faces in photos before sharing.', 'Same images'],
  ['office', 'Documents', 'Office files to PDF', 'Convert Word, Excel and PowerPoint files, or PDF/A for archives.', 'PDF'],
  ['table', 'Documents', 'Convert tables', 'Turn CSV and JSON into Excel files, or the other way round.', 'XLSX'],
  ['text', 'Documents', 'Extract text', 'Get the plain text of PDF and Word documents.', 'TXT'],
  ['privacy', 'Files', 'Remove metadata', 'Strip GPS location, camera and author details before sharing.', 'Same files'],
  ['rename', 'Files', 'Rename a batch', 'Add a three-digit number before each original name.', 'Numbered files'],
  ['extract', 'Files', 'Extract a ZIP', 'Unpack one level and collect the files in a flat folder.', 'ZIP archive'],
];

/**
 * On a task page of the site, such as /merge-pdf (site/tasks.mjs, built by site/finish.mjs):
 * the action it is about, its settings and its own words. Null on the home page.
 */
type TaskPage = { action: string; values?: Values; h1: string; lead: string; drop: string };
const task: TaskPage | null = (() => {
  try { return JSON.parse(document.getElementById('task')?.textContent || 'null'); } catch { return null; }
})();

type Ran = Parameters<typeof addRecent>[0];
/** A quick action to use again, from the Recent list. */
export type Pending = { actionId: string; values?: Values; title: string };

const AUTO = 'forkframe.autoDownload';
const readAuto = () => { try { return localStorage.getItem(AUTO) !== '0'; } catch { return true; } };

/** Drop any files, look at them, pick an action, get the result, and go on from it. */
function QuickTool({ onRan, pending, onPending }: { onRan: (run: Ran) => void; pending: Pending | null; onPending: (p: Pending | null) => void }) {
  const [files, setFiles] = useState<File[]>([]);
  const [facts, setFacts] = useState<(Facts | undefined)[]>([]);
  const [shown, setShown] = useState(0);
  const [chosenId, setChosenId] = useState('');
  const [values, setValues] = useState<Values>({});
  const [status, setStatus] = useState('');
  /** The error of the last run, while the status still shows it. */
  const [failed, setFailed] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const stopper = useRef<AbortController | null>(null);
  const [over, setOver] = useState(false);
  const [result, setResult] = useState<{ url: string; name: string } | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [auto, setAuto] = useState(readAuto);
  /** The file sets before each "Keep working on the result", to go back to. */
  const [trail, setTrail] = useState<{ label: string; files: File[] }[]>([]);
  const [label, setLabel] = useState('');
  /** Turns, mirror, light and color set by hand; images only. */
  const [adjust, setAdjust] = useState<Adjust>(noAdjust);
  const [player, setPlayer] = useState<HTMLMediaElement | null>(null);
  const [cropping, setCropping] = useState(false);
  /** The shown image's own size, once drawn. */
  const [imageSize, setImageSize] = useState<{ width: number; height: number }>();
  const input = useRef<HTMLInputElement>(null);
  const adder = useRef<HTMLInputElement>(null);
  const folder = useRef<HTMLInputElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const resultBox = useRef<HTMLDivElement>(null);
  const types = [...new Set(files.map(fileMedia))];

  // Cheap facts for every file, one after the other: they decide which actions make sense.
  // Facts already read for a file are kept when files are added, removed or moved.
  const known = useRef(new WeakMap<File, Facts>());
  useEffect(() => {
    let current = true;
    setFacts(files.map((f) => known.current.get(f)));
    (async () => {
      for (let i = 0; i < files.length && current; i++) {
        if (known.current.has(files[i])) continue;
        const f = await inspect(files[i], fileMedia(files[i]));
        known.current.set(files[i], f);
        if (current) setFacts((all) => all.map((x, j) => (j === i ? f : x)));
      }
    })();
    return () => { current = false; };
  }, [files]);

  const infos: FileInfo[] = useMemo(() => files.map((f, i) => ({ name: f.name, media: fileMedia(f), facts: facts[i] })), [files, facts]);
  const available = useMemo(() => actionsFor(infos), [infos]);
  const chosen = available.find((a) => a.id === chosenId);

  const choose = (a: Action | null, preset?: Values) => {
    setChosenId(a?.id ?? '');
    const base = a ? initialValues(a) : {};
    // Settings from an earlier run, as far as they still fit this action.
    if (a && preset) for (const f of a.fields) if (f.key in preset && (f.kind !== 'select' || f.options!.some(([o]) => o === String(preset[f.key])))) base[f.key] = preset[f.key];
    setValues(base); setStatus(''); setDone(false); setResult(null);
  };
  // An action can disappear when more is known about the files; a format choice can lose the file's own format.
  useEffect(() => {
    if (!files.length) return;
    const wanted = pending && available.find((a) => a.id === pending.actionId);
    if (wanted) { choose(wanted, pending!.values); onPending(null); return; }
    if (!chosen) {
      // A task page's own action comes first when it fits the files.
      const own = task && available.find((a) => a.id === task.action);
      const first = own ?? grouped(available)[0]?.[1][0] ?? null;
      choose(first, own ? task!.values : undefined);
      if (!first) setStatus('No quick action fits this mix of files. Open the editor to build a workflow.');
      else if (task && !own) setStatus(`“${actions.find((a) => a.id === task.action)?.title}” does not fit these files, so another action is chosen.`);
      return;
    }
    setValues((v) => {
      const fixed = { ...v };
      for (const f of chosen.fields) if (f.kind === 'select' && !f.options!.some(([o]) => o === String(v[f.key]))) fixed[f.key] = f.initial;
      return Object.keys(fixed).some((k) => fixed[k] !== v[k]) ? fixed : v;
    });
  }, [available, chosen, files.length, pending]);

  // "Use again" from Recent: with files here, pick the action; without, ask for files first.
  useEffect(() => {
    if (!pending) return;
    scrollTo({ top: 0, behavior: 'smooth' });
    if (!files.length) {
      setStatus('Choose files for “' + pending.title + '”. Its settings from last time are kept.');
      input.current?.click();
    } else if (!available.some((a) => a.id === pending.actionId)) {
      setStatus('“' + pending.title + '” does not fit these files. Choose other files.');
      onPending(null);
    }
  }, [pending]);

  /** Replace the files, or add to them. */
  const take = (list: File[], add = false) => {
    if (busy) return;
    list = list.filter(wanted);
    if (!list.length) { if (add) return; setStatus('There were no files to use there.'); return; }
    const next = add ? merge(files, list) : list;
    const problem = tooMuch(next);
    if (problem) { setStatus(problem); return; }
    if (add && next.length === files.length) { setStatus('These files are already here.'); return; }
    if (!add) { setTrail([]); setLabel(''); setChosenId(''); setValues({}); setAdjust(noAdjust); setCropping(false); }
    setStatus(add ? 'Added ' + (next.length - files.length) + (next.length - files.length === 1 ? ' file.' : ' files.') : '');
    setDone(false);
    setResult(null);
    setOutcome(null);
    setShown(add ? files.length : 0);
    setFiles(next);
  };
  const change = (next: File[], keepShown = shown) => {
    setOutcome(null); setDone(false); setResult(null); setStatus('');
    setFiles(next);
    setShown(Math.max(0, Math.min(keepShown, next.length - 1)));
  };
  const remove = (i: number) => {
    const next = files.filter((_, j) => j !== i);
    if (!next.length) return clear();
    change(next, i < shown ? shown - 1 : shown);
  };
  const reorder = (from: number, to: number) => change(move(files, from, to), shown === from ? to : shown);
  const clear = () => { setAdjust(noAdjust); setCropping(false); setFiles([]); setTrail([]); setLabel(''); setChosenId(''); setValues({}); setStatus(''); setDone(false); setResult(null); setOutcome(null); };
  useEffect(() => () => { if (result) URL.revokeObjectURL(result.url); }, [result]);

  // Files dropped anywhere on the page, folders included; pasted files and screenshots.
  const latest = useRef({ take, busy, has: false });
  latest.current = { take, busy, has: files.length > 0 };
  useEffect(() => {
    let depth = 0;
    const enter = (e: DragEvent) => { if (!carriesFiles(e.dataTransfer)) return; e.preventDefault(); depth++; setOver(true); };
    const overPage = (e: DragEvent) => { if (!carriesFiles(e.dataTransfer)) return; e.preventDefault(); e.dataTransfer!.dropEffect = 'copy'; };
    const leave = (e: DragEvent) => { if (!carriesFiles(e.dataTransfer)) return; depth = Math.max(0, depth - 1); if (!depth) setOver(false); };
    const drop = async (e: DragEvent) => {
      if (!carriesFiles(e.dataTransfer)) return;
      e.preventDefault();
      depth = 0;
      setOver(false);
      const { take, has } = latest.current;
      take(await filesFromDrop(e.dataTransfer!), has);
    };
    const paste = (e: ClipboardEvent) => {
      if ((e.target as HTMLElement).matches?.('input, textarea, [contenteditable]')) return;
      const list = filesFromClipboard(e.clipboardData);
      if (!list.length) return;
      e.preventDefault();
      latest.current.take(list, latest.current.has);
    };
    addEventListener('dragenter', enter);
    addEventListener('dragover', overPage);
    addEventListener('dragleave', leave);
    addEventListener('drop', drop);
    addEventListener('paste', paste);
    return () => {
      removeEventListener('dragenter', enter);
      removeEventListener('dragover', overPage);
      removeEventListener('dragleave', leave);
      removeEventListener('drop', drop);
      removeEventListener('paste', paste);
    };
  }, []);

  const allImages = files.length > 0 && files.every((f) => fileMedia(f) === 'image');
  const fullGraph = (a: Action, v: Values) => withSteps(a.graph(v, types), allImages ? adjustSteps(adjust) : []);
  const graph = () => fullGraph(chosen!, values);
  // On forkframe.app files never leave the browser: actions that need server tools are marked.
  const needsServer = (a: Action, v: Values) => SITE && !!serverStep(a.graph(v, types));
  const marked = useMemo(() => new Set(available.filter((a) => needsServer(a, initialValues(a))).map((a) => a.id)), [available]); // eslint-disable-line react-hooks/exhaustive-deps
  const shownFile = files[shown] as File | undefined;
  const shownMedia = shownFile ? fileMedia(shownFile) : null;
  const plan = chosen && allImages ? imagePlan(fullGraph(chosen, values)) : null;
  const timed = chosen && (shownMedia === 'video' || shownMedia === 'audio') && chosen.fields.some((f) => f.key === 'start');
  const pageCount = facts[shown]?.pages ?? 0;
  const paged = chosen && shownMedia === 'pdf' && pageCount > 0 && (chosen.id === 'pages' || chosen.id === 'pdf-images');

  /** The chosen action on the shown file only: the result is shown, not downloaded or remembered. */
  const tryIt = async () => {
    if (!chosen || busy || !shownFile) return;
    setBusy(true); setDone(false); setResult(null); setOutcome(null);
    const began = performance.now();
    const form = new FormData();
    form.append('graph', JSON.stringify(graph()));
    try {
      const u = await uploadable(shownFile);
      form.append('files', u, u.name);
      stopper.current = new AbortController();
      const r = await runWorkflow(form, setStatus, true, { signal: stopper.current.signal });
      setStatus('Tried on ' + shownFile.name + '. Run applies it to ' + (files.length === 1 ? 'the file' : 'all ' + files.length + ' files') + '.');
      setOutcome({ blob: r.blob, name: r.name, count: r.count, action: chosen.title, inputs: [shownFile], elapsed: performance.now() - began, preview: true });
      setTimeout(() => resultBox.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }), 60);
    } catch (e) {
      setStatus((e as Error).message);
      setFailed(SITE && reportable(e) ? (e as Error).message : '');
    } finally {
      stopper.current = null;
      setBusy(false);
    }
  };
  const run = async () => {
    if (!chosen || busy) return;
    setBusy(true);
    setDone(false);
    setResult(null);
    setOutcome(null);
    const began = performance.now();
    const form = new FormData();
    form.append('graph', JSON.stringify(graph()));
    try {
      for (const f of files) { const u = await uploadable(f); form.append('files', u, u.name); }
      stopper.current = new AbortController();
      const r = await runWorkflow(form, setStatus, true, { signal: stopper.current.signal });
      const url = URL.createObjectURL(r.blob);
      setResult({ url, name: r.name });
      if (auto) download(r.blob, r.name);
      setStatus('Done · ' + r.count + (r.count === 1 ? ' file · ' : ' files · ') + kb(r.blob.size));
      setDone(true);
      setOutcome({ blob: r.blob, name: r.name, count: r.count, action: chosen.title, inputs: files, elapsed: performance.now() - began });
      setTimeout(() => resultBox.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }), 60);
      // Text people typed (a watermark, words to redact) stays out of the history.
      const kept = Object.fromEntries(chosen.fields.filter((f) => f.kind !== 'text').map((f) => [f.key, values[f.key]]));
      onRan({
        time: Date.now(), action: chosen.title, result: r.name, actionId: chosen.id, values: kept,
        files: files.map((f) => ({ name: f.name, size: f.size, type: formatLabel(f.name) })),
      });
    } catch (e) {
      setStatus((e as Error).message);
      setFailed(SITE && reportable(e) ? (e as Error).message : '');
    } finally {
      stopper.current = null;
      setBusy(false);
    }
  };
  const latestRun = useRef(run);
  latestRun.current = run;
  // Ctrl+Enter (⌘+Enter on a Mac) runs the chosen action from anywhere on the page.
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.repeat) { e.preventDefault(); void latestRun.current(); }
    };
    addEventListener('keydown', key);
    return () => removeEventListener('keydown', key);
  }, []);

  const keepWorking = async () => {
    if (!outcome) return;
    try {
      const next = await resultFiles(outcome.blob, outcome.name, /\.zip$/i.test(outcome.name) && (outcome.count > 1 || outcome.name === 'Forkframe.zip'));
      if (!next.length) { setStatus('The result has no files to work on.'); return; }
      setTrail((t) => [...t, { label: label || (files.length === 1 ? files[0].name : files.length + ' original files'), files }]);
      setLabel(outcome.action);
      setAdjust(noAdjust); setCropping(false);
      setOutcome(null); setDone(false); setResult(null);
      setStatus('Now working on the result of ' + outcome.action + '. Pick the next action.');
      setChosenId(''); setValues({});
      setShown(0);
      setFiles(next);
      scrollTo({ top: 0, behavior: 'smooth' });
    } catch {
      setStatus('Could not read the result. Download it and drop it here instead.');
    }
  };
  const back = (i: number) => {
    const step = trail[i];
    setTrail(trail.slice(0, i));
    setLabel(i ? step.label : '');
    setAdjust(noAdjust); setCropping(false);
    setOutcome(null); setDone(false); setResult(null); setStatus(''); setChosenId(''); setValues({});
    setShown(0);
    setFiles(step.files);
  };
  const setAutoDownload = (on: boolean) => { setAuto(on); try { localStorage.setItem(AUTO, on ? '1' : '0'); } catch { /* the choice lasts for this page */ } };

  const edit = async () => {
    if (!chosen) return;
    try {
      await giveHandoff({ graph: graph(), files });
      location.href = PATHS.editor + '#handoff';
    } catch {
      setStatus('Your browser blocked local storage. Open the editor and add the files there.');
    }
  };
  const progress = busy ? (/^Uploading (\d+)%/.exec(status)?.[1] ? +/^Uploading (\d+)%/.exec(status)![1] : null) : null;
  const total = files.reduce((n, f) => n + f.size, 0);

  return (
    <section id="quick" className={(over ? 'over ' : '') + (files.length ? 'loaded' : '')}>
      <input id="quickInput" ref={input} type="file" multiple hidden onChange={(e) => { take([...(e.target.files ?? [])]); e.target.value = ''; }} />
      <input id="addInput" ref={adder} type="file" multiple hidden onChange={(e) => { take([...(e.target.files ?? [])], files.length > 0); e.target.value = ''; }} />
      <input id="folderInput" ref={folder} type="file" multiple hidden {...{ webkitdirectory: '' }}
        onChange={(e) => { take([...(e.target.files ?? [])], files.length > 0); e.target.value = ''; }} />
      {over && <div id="dropOverlay" aria-hidden="true"><div><b>{files.length ? 'Drop to add to your ' + (files.length === 1 ? 'file' : files.length + ' files') : 'Drop your files'}</b><small>Files and whole folders</small></div></div>}
      {!files.length && <>
        <div id="intro">
          <h1>{task ? task.h1 : <>A quiet workbench <em>for your files.</em></>}</h1>
          <p>{task ? task.lead : 'Drop images, video, audio, PDFs, tables or archives. Look inside, adjust with a live preview, then convert, trim, merge or clean them, and keep going from the result.'}</p>
        </div>
        <div id="workspace" className="empty">
          <div id="look">
            <button id="drop" onClick={() => input.current!.click()}>
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 15V3 M7 8L12 3L17 8 M4 14V20H20V14" /></svg>
              <b>{task?.drop ?? 'Drop files or folders here'}</b>
              <small>or click to choose · paste with <kbd>{modKey}</kbd> <kbd>V</kbd></small>
              <small className="limits">Up to {MAX_FILES} files and 512 MiB at once</small>
            </button>
            <div id="quickStatus" role="status">{status}</div>
          </div>
          <aside id="ops" aria-label="What Forkframe can do">
            <h2>What it can do</h2>
            <ul className="abilities">
              {abilities.map(([g, text]) => (
                <li key={g} style={{ '--tone': groups[g][0] } as React.CSSProperties}><Icon path={groups[g][1]} /><span><b>{g}</b><small>{text}</small></span></li>
              ))}
            </ul>
            <div className="row">
              <button className="btn primary" id="quickPick" onClick={() => input.current!.click()}>Choose files</button>
              <button className="btn" id="quickFolder" onClick={() => folder.current!.click()}>Choose a folder</button>
              <a href={PATHS.editor} className="link">Open the editor ↗</a>
            </div>
            {SITE
              ? <small className="note">Images, PDFs and files are processed in your browser and never uploaded. Actions marked Cloud (video, audio, scans, office files) run in Forkframe Cloud with a free account, which deletes the files after the run. <a href="/privacy">Privacy</a> · <a href="/plans">Plans</a></small>
              : <small className="note">Previews are made in your browser; PDF pages and HEIC photos are drawn by this Forkframe server. Files are processed only when you run an action, and are not kept.</small>}
          </aside>
        </div>
      </>}
      {files.length > 0 && <div id="workspace">
        <div id="quickFiles" className="row">
          {trail.length > 0 && (
            <nav id="trail" aria-label="Steps so far">
              {trail.map((t, i) => <span key={i}><button className="link" onClick={() => back(i)} title="Go back to these files">{t.label}</button><i aria-hidden="true">›</i></span>)}
              <b>{label}</b>
            </nav>
          )}
          {!trail.length && <b>{files.length === 1 ? files[0].name : files.length + ' files'}</b>}
          {trail.length > 0 && <small>{files.length === 1 ? files[0].name : files.length + ' files'}</small>}
          <small>{kb(total)}</small>
          <div className="space" />
          {files.length > 1 && (
            <select id="sortFiles" aria-label="Sort files" value="" onChange={(e) => { if (e.target.value) change(sortFiles(files, e.target.value as Order), 0); }}>
              <option value="">Sort…</option>
              {orders.map(([v, t]) => <option key={v} value={v}>{t}</option>)}
            </select>
          )}
          <button className="link" id="quickAdd" onClick={() => adder.current!.click()}>Add files</button>
          <button className="link" onClick={() => folder.current!.click()}>Add a folder</button>
          <button className="link" onClick={() => input.current!.click()}>Choose other files</button>
          <button className="link" id="quickClear" onClick={clear}>Clear</button>
        </div>
        <div id="look">
          <div ref={resultBox}>
            {outcome && <ResultView outcome={outcome} auto={auto} onAuto={setAutoDownload} busy={busy}
              onContinue={() => void keepWorking()} onDismiss={() => setOutcome(null)} />}
          </div>
          {files.length > 1 && <FileList files={files} shown={shown} onShow={setShown} onRemove={remove} onMove={reorder} onAdd={() => adder.current!.click()} />}
          <Preview key={files.indexOf(files[shown]) + files[shown].name} file={files[shown]} canPick={(id) => available.some((a) => a.id === id)}
            onMedia={setPlayer}
            stage={plan && shownMedia === 'image' ? (setLive) => (
              <LiveImage file={files[shown]} plan={plan} onSize={(s) => { setLive(s); setImageSize(s); }}
                crop={cropping ? { box: adjust.crop ?? { left: 0, top: 0, w: 100, h: 100 }, ratio: adjust.ratio, onBox: (crop) => setAdjust((a) => ({ ...a, crop })) } : undefined} />
            ) : undefined}
            below={timed ? (
              <Timeline media={player} start={+values.start || 0} end={chosen!.fields.some((f) => f.key === 'end') ? +values.end || 0 : undefined}
                onChange={(start, end) => setValues((v) => ({ ...v, start, ...(end === undefined ? {} : { end }) }))} />
            ) : paged ? (
              <PagePicker file={files[shown]} count={pageCount} ordered={chosen!.id === 'pages'} rotate={+values.rotate || 0}
                spec={String(values[chosen!.id === 'pages' ? 'keep' : 'pages'] ?? '')}
                onSpec={(spec) => setValues((v) => ({ ...v, [chosen!.id === 'pages' ? 'keep' : 'pages']: spec }))} />
            ) : undefined}
            onPick={(id) => { const a = available.find((x) => x.id === id); if (a) { choose(a); panel.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); } }} />
        </div>
        <div id="ops" ref={panel}>
          <h2>What now?</h2>
          {chosen && <Panel action={chosen} server={needsServer(chosen, values)} values={values} onValues={setValues} busy={busy} progress={progress} status={status} done={done}
            resultLink={result ?? undefined} onRun={() => (busy ? stopper.current?.abort() : void run())} onEdit={() => void edit()}
            adjust={allImages ? adjust : undefined} onAdjust={setAdjust} count={files.length}
            imageSize={imageSize} cropping={cropping} onCropping={setCropping}
            onTry={plan ? undefined : () => void tryIt()} tryName={shownFile?.name} failed={!!failed && failed === status && !busy} />}
          {!chosen && <div id="quickStatus" role="status">{status}</div>}
          {available.length > 1 && <h3 className="other">{chosen ? 'Or choose another action' : 'Choose an action'}</h3>}
          {available.length > 0 && <Chooser list={available} marked={marked} chosen={chosenId} onChoose={(a) => { choose(a); if (matchMedia('(max-width: 860px)').matches) setTimeout(() => panel.current?.querySelector('#fields')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }), 30); }} />}
        </div>
      </div>}
    </section>
  );
}

function Templates() {
  const [category, setCategory] = useState<'All' | Group>('All');
  const [query, setQuery] = useState('');
  const q = query.trim().toLowerCase();
  const shown = presets.filter(([, kind, title, desc, output]) =>
    (category === 'All' || category === kind) && [kind, title, desc, output].join(' ').toLowerCase().includes(q));
  return (
    <section id="library">
      <div className="row"><h2>What do you want to do?</h2><div className="space" />
        <input type="search" id="find" aria-label="Search templates" placeholder="Search templates…" value={query} onChange={(e) => setQuery(e.target.value)} />
      </div>
      <nav id="filters" aria-label="Filter templates">
        {(['All', ...Object.keys(groups)] as ('All' | Group)[]).map((name) => (
          <button key={name} aria-pressed={category === name} onClick={() => setCategory(name)}>{name}</button>
        ))}
      </nav>
      <div id="cards">
        {shown.map(([id, kind, title, desc, output]) => (
          <a key={id} href={PATHS.editor + '#start=' + id} className="recipe" style={{ '--tone': groups[kind][0] } as React.CSSProperties}>
            <div className="row"><Icon path={groups[kind][1]} />{kind}<div className="space" />↗</div>
            <h3>{title}</h3><p>{desc}</p><small>{output}</small>
          </a>
        ))}
      </div>
      <p id="none" hidden={shown.length > 0}>No templates match. <button id="clear" className="btn" onClick={() => { setCategory('All'); setQuery(''); }}>Clear filters</button></p>
    </section>
  );
}

function Start() {
  const [recent, setRecent] = useState<Recent[]>(() => loadRecent());
  const [pending, setPending] = useState<Pending | null>(null);
  return <>
    <TopBar current="home" />
    <main>
      <QuickTool onRan={(run) => setRecent(addRecent(run))} pending={pending} onPending={setPending} />
      <RecentRuns runs={recent} onClear={() => setRecent(clearRecent())}
        onReuse={(r) => setPending({ actionId: r.actionId!, values: r.values, title: r.action })} />
      {!task && <Templates />}
    </main>
    {SITE && !task && <MacTeaser />}
    {SITE
      ? <footer>Runs in your browser · Cloud for video, audio and office files.<div className="space" /><a href="/tools">All tools</a><a href="/plans">Plans</a><a href="/terms">Terms</a><a href="/refunds">Refunds</a><a href="/privacy">Privacy</a><a href="/feedback">Feedback</a><a href={LINKS.source} target="_blank" rel="noopener">Source</a><a href={LINKS.business}>Forkframe Business</a><a href={PATHS.editor}>Node editor ↗</a></footer>
      : <footer>Quick actions and editor workflows run on the same Forkframe engine.<div className="space" /><a href={PATHS.editor}>Node editor ↗</a></footer>}
  </>;
}

createRoot(document.getElementById('root')!).render(<StrictMode><Start /></StrictMode>);
