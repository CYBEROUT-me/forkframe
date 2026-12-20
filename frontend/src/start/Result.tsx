/**
 * What a run made, shown on the page: the result itself (or every file of a batch), how its size
 * compares with the originals, a before/after slider for a single image, and ways to go on:
 * download, or keep working on the result with another action.
 */
import { useEffect, useMemo, useState } from 'react';
import { fileMedia } from '../editor/files';
import { download } from '../shared/api';
import { Icon } from '../shared/ui';
import { asFile, mimeOf } from './files';
import { formatLabel, kb } from './format';
import { inspect, type Facts } from './inspect';
import { kindOf, Viewer } from './Preview';
import { readZipBlob, readZipDirectory, type ZipEntry } from './zipread';

export interface Outcome {
  blob: Blob;
  name: string;
  count: number;
  action: string;
  inputs: File[];
  /** Milliseconds from Run to the result. */
  elapsed: number;
  /** Tried on one file only, not downloaded. */
  preview?: boolean;
}

const isArchive = (o: Outcome) => /\.zip$/i.test(o.name) && (o.count > 1 || o.name === 'Forkframe.zip');
const images = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/avif']);

/** "64% smaller", "2.3× larger", "same size". */
export function change(before: number, after: number): { text: string; better: boolean | null } {
  if (!before || !after) return { text: '', better: null };
  const ratio = after / before;
  if (Math.abs(1 - ratio) < 0.01) return { text: 'about the same size', better: null };
  if (ratio < 1) return { text: Math.round((1 - ratio) * 100) + '% smaller', better: true };
  return { text: (ratio >= 2 ? ratio.toFixed(1) + '× ' : Math.round((ratio - 1) * 100) + '% ') + 'larger', better: false };
}

const seconds = (ms: number) => (ms < 1000 ? 'under a second' : (ms / 1000).toFixed(ms < 10000 ? 1 : 0) + ' s');

/** Before and after, one over the other; drag the line to compare. */
function Compare({ before, after }: { before: File; after: File }) {
  const [urls, setUrls] = useState<[string, string]>(['', '']);
  const [at, setAt] = useState(50);
  const [usable, setUsable] = useState(true);
  const [sizes, setSizes] = useState<[number, number][]>([]);
  useEffect(() => {
    const a = URL.createObjectURL(before), b = URL.createObjectURL(after);
    setUrls([a, b]);
    return () => { URL.revokeObjectURL(a); URL.revokeObjectURL(b); };
  }, [before, after]);
  // Only pictures of the same shape line up; otherwise the result is shown alone.
  useEffect(() => {
    if (sizes[0] && sizes[1]) {
      const [[w1, h1], [w2, h2]] = sizes;
      if (Math.abs(w1 / h1 - w2 / h2) > 0.02) setUsable(false);
    }
  }, [sizes]);
  const loaded = (i: number) => (e: React.SyntheticEvent<HTMLImageElement>) => {
    const { naturalWidth: w, naturalHeight: h } = e.currentTarget;
    setSizes((s) => { const n = [...s]; n[i] = [w, h]; return n; });
  };
  if (!urls[0]) return null;
  if (!usable) return <img className="resultImage" src={urls[1]} alt={'Result: ' + after.name} />;
  return (
    <div className="compare" style={{ '--at': at + '%' } as React.CSSProperties}>
      <img src={urls[0]} alt={'Original: ' + before.name} onLoad={loaded(0)} onError={() => setUsable(false)} />
      <img className="after" src={urls[1]} alt={'Result: ' + after.name} onLoad={loaded(1)} />
      <i className="divider" aria-hidden="true" />
      <span className="tag before">Before</span><span className="tag afterTag">After</span>
      <input type="range" min={0} max={100} value={at} aria-label="Compare before and after" onChange={(e) => setAt(+e.target.value)} />
    </div>
  );
}

/** One file of the result, shown with the same viewers as the originals. */
function Single({ file, original }: { file: File; original?: File }) {
  const media = fileMedia(file);
  const [facts, setFacts] = useState<Facts>();
  useEffect(() => {
    let live = true;
    setFacts(undefined);
    inspect(file, media, true).then((f) => { if (live) setFacts(f); });
    return () => { live = false; };
  }, [file, media]);
  const compare = original && images.has(file.type) && fileMedia(original) === 'image';
  return (
    <div className="resultView" data-kind={compare ? 'compare' : kindOf(media, facts)}>
      {compare ? <Compare before={original} after={file} /> : <Viewer file={file} media={media} facts={facts} setLive={() => undefined} />}
    </div>
  );
}

function Thumb({ blob, entry }: { blob: Blob; entry: ZipEntry }) {
  const [url, setUrl] = useState('');
  const image = images.has(mimeOf(entry.name));
  useEffect(() => {
    if (!image || entry.size > 20 * 1024 ** 2) return;
    let u = '', live = true;
    readZipBlob(blob, entry).then((data) => {
      if (!data || !live) return;
      u = URL.createObjectURL(new Blob([data], { type: mimeOf(entry.name) }));
      setUrl(u);
    }).catch(() => undefined);
    return () => { live = false; if (u) URL.revokeObjectURL(u); };
  }, [blob, entry, image]);
  return <span className="thumb">{url ? <img src={url} alt="" /> : <b>{formatLabel(entry.name).slice(0, 4)}</b>}</span>;
}

/** Every file of a batch result: pick one to see it and download it on its own. */
function Batch({ outcome }: { outcome: Outcome }) {
  const [entries, setEntries] = useState<ZipEntry[] | null>(null);
  const [open, setOpen] = useState<{ entry: ZipEntry; file: File } | null>(null);
  useEffect(() => {
    let live = true;
    setOpen(null);
    readZipDirectory(outcome.blob).then((all) => { if (live) setEntries(all.filter((e) => !e.directory)); }).catch(() => live && setEntries([]));
    return () => { live = false; };
  }, [outcome]);
  const show = async (entry: ZipEntry) => {
    const data = await readZipBlob(outcome.blob, entry);
    if (data) setOpen({ entry, file: asFile(new Blob([data], { type: mimeOf(entry.name) }), entry.name.split('/').pop()!) });
  };
  if (!entries) return <div className="tile"><small>Reading the result…</small></div>;
  const shown = entries.slice(0, 200);
  return (
    <div className="batch">
      <ul className="gallery" aria-label="Files in the result">
        {shown.map((e) => (
          <li key={e.name}>
            <button className="fileItem" aria-current={open?.entry === e} onClick={() => void show(e)} title={e.name}>
              <Thumb blob={outcome.blob} entry={e} />
              <span className="fileName">{e.name}</span>
              <small>{formatLabel(e.name)} · {kb(e.size)}</small>
            </button>
          </li>
        ))}
      </ul>
      {entries.length > shown.length && <small className="cut">and {entries.length - shown.length} more in the ZIP</small>}
      {open && (
        <div className="opened appear">
          <div className="row"><b title={open.entry.name}>{open.entry.name}</b><div className="space" />
            <button className="link" onClick={() => download(open.file, open.file.name)}>Download this file</button>
            <button className="link" onClick={() => setOpen(null)}>Close</button>
          </div>
          <Single file={open.file} />
        </div>
      )}
    </div>
  );
}

interface Props {
  outcome: Outcome;
  auto: boolean;
  onAuto: (on: boolean) => void;
  onContinue: () => void;
  onDismiss: () => void;
  busy: boolean;
}

export function ResultView({ outcome, auto, onAuto, onContinue, onDismiss, busy }: Props) {
  const archive = isArchive(outcome);
  const file = useMemo(() => asFile(outcome.blob, outcome.name), [outcome]);
  const before = outcome.inputs.reduce((n, f) => n + f.size, 0);
  const diff = change(before, outcome.blob.size);
  return (
    <section id="resultCard" className={'appear' + (outcome.preview ? ' preview' : '')} aria-label="Result">
      <div className="resultHead">
        <Icon path="M5 12.5L10 17.5L19 7" />
        <div>
          <b>{outcome.preview ? outcome.action + ' · tried on ' + outcome.inputs[0].name : outcome.action + ' · ready'}</b>
          <small>{outcome.count === 1 ? outcome.name : outcome.count + ' files in ' + outcome.name} · made in {seconds(outcome.elapsed)}</small>
        </div>
        <div className="space" />
        <button className="link" id="resultClose" onClick={onDismiss} aria-label="Hide the result">Hide</button>
      </div>
      <div className="sizes" id="resultSizes">
        <span><small>Before</small><b>{kb(before)}</b></span>
        <span className="arrow" aria-hidden="true">→</span>
        <span><small>After</small><b>{kb(outcome.blob.size)}</b></span>
        {diff.text && <em className={diff.better === true ? 'good' : diff.better === false ? 'bad' : ''}>{diff.text}</em>}
      </div>
      {archive ? <Batch outcome={outcome} /> : <Single file={file} original={outcome.inputs.length === 1 ? outcome.inputs[0] : undefined} />}
      <div className="resultActions">
        <button className="btn primary" id="resultDownload" onClick={() => download(outcome.blob, outcome.name)}>Download {archive ? 'ZIP' : formatLabel(outcome.name)}</button>
        {!outcome.preview && <button className="btn" id="continue" disabled={busy} onClick={onContinue}
          title="Use the result as the new files, to run another action on it">Keep working on the result →</button>}
        <div className="space" />
        {!outcome.preview && <label className="check"><input type="checkbox" id="autoDownload" checked={auto} onChange={(e) => onAuto(e.target.checked)} />Download automatically</label>}
      </div>
    </section>
  );
}
