/** The preview of dropped files: a list to switch between them, a viewer for the shown one and its details. */
import { useEffect, useRef, useState } from 'react';
import { fileMedia, previewImage } from '../editor/files';
import type { Media } from '../graph/types';
import { Icon } from '../shared/ui';
import { details, type Live } from './details';
import { formatLabel, formatOf, kb } from './format';
import { inspect, type Facts, type Grid } from './inspect';

const thumbnailed = new Set(['jpeg', 'png', 'webp', 'gif', 'avif', 'bmp', 'svg']);

function Thumb({ file, media }: { file: File; media: Media }) {
  const [url, setUrl] = useState('');
  const show = media === 'image' && thumbnailed.has(formatOf(file.name));
  useEffect(() => {
    if (!show) return;
    const u = URL.createObjectURL(file);
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [file, show]);
  return <span className="thumb">{show && url ? <img src={url} alt="" loading="lazy" decoding="async" onError={() => setUrl('')} /> : <b>{formatLabel(file.name).slice(0, 4)}</b>}</span>;
}

const DRAG = 'application/x-forkframe-file';

interface ListProps {
  files: File[];
  shown: number;
  onShow: (i: number) => void;
  onRemove: (i: number) => void;
  onMove: (from: number, to: number) => void;
  onAdd: () => void;
}

/**
 * The files in their order: switch between them, drag or Alt+Arrow to reorder (the order is the
 * order of merged pages and numbered names), Delete or × to take one out.
 */
export function FileList({ files, shown, onShow, onRemove, onMove, onAdd }: ListProps) {
  const [dragged, setDragged] = useState<number | null>(null);
  const [target, setTarget] = useState<number | null>(null);
  const list = useRef<HTMLUListElement>(null);
  const focus = (i: number) => setTimeout(() => list.current?.querySelectorAll<HTMLButtonElement>('.fileItem')[i]?.focus());
  const key = (e: React.KeyboardEvent, i: number) => {
    const step = e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : 0;
    if (step && e.altKey) {
      e.preventDefault();
      const to = Math.min(files.length - 1, Math.max(0, i + step));
      onMove(i, to);
      focus(to);
    } else if (step) {
      e.preventDefault();
      const to = Math.min(files.length - 1, Math.max(0, i + step));
      onShow(to);
      focus(to);
    } else if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      onRemove(i);
      focus(Math.min(i, files.length - 2));
    }
  };
  return (
    <div id="tray">
      <ul id="fileList" ref={list} aria-label="Files, in order. Alt and an arrow key moves a file; Delete removes it.">
        {files.map((f, i) => (
          <li key={f.name + f.size + f.lastModified + i} draggable
            className={(dragged === i ? 'dragged ' : '') + (target === i && dragged !== null && dragged !== i ? (dragged < i ? 'after' : 'before') : '')}
            onDragStart={(e) => { setDragged(i); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData(DRAG, String(i)); }}
            onDragEnd={() => { setDragged(null); setTarget(null); }}
            onDragOver={(e) => { if (dragged === null) return; e.preventDefault(); e.stopPropagation(); setTarget(i); }}
            onDrop={(e) => {
              if (dragged === null) return;
              e.preventDefault(); e.stopPropagation();
              onMove(dragged, i);
              setDragged(null); setTarget(null);
            }}>
            <button className="fileItem" aria-current={i === shown} onClick={() => onShow(i)} onKeyDown={(e) => key(e, i)} title={f.name}>
              <span className="order" aria-hidden="true">{i + 1}</span>
              <Thumb file={f} media={fileMedia(f)} />
              <span className="fileName">{f.name}</span>
              <small>{formatLabel(f.name)} · {kb(f.size)}</small>
            </button>
            <button className="remove" aria-label={'Remove ' + f.name} title="Remove" onClick={() => onRemove(i)}>×</button>
          </li>
        ))}
      </ul>
      <button className="addTile" id="addMore" onClick={onAdd}><b>＋</b><small>Add files</small></button>
    </div>
  );
}

function Sheet({ grid }: { grid: Grid }) {
  const head = grid.header ? grid.rows[0] : undefined, body = grid.rows.slice(grid.header ? 1 : 0);
  const columns = Math.max(grid.columns, 1);
  const cells = (row: string[]) => Array.from({ length: columns }, (_, i) => <td key={i} title={row[i]}>{row[i] ?? ''}</td>);
  const shownRows = body.length + (head ? 1 : 0);
  return (
    <div className="sheetBox">
      <table className="sheet">
        {head && <thead><tr><th>#</th>{Array.from({ length: columns }, (_, i) => <th key={i} title={head[i]}>{head[i] ?? ''}</th>)}</tr></thead>}
        <tbody>{body.map((r, i) => <tr key={i}><th>{i + 1}</th>{cells(r)}</tr>)}</tbody>
      </table>
      {(grid.more || shownRows < grid.total) && <small className="cut">Showing the first {body.length.toLocaleString('en-US')} rows.</small>}
    </div>
  );
}

function Entries({ facts }: { facts: Facts }) {
  const { entries } = facts.zip!;
  const shown = entries.slice(0, 500);
  return (
    <div className="entriesBox">
      <ul className="entries">
        {shown.map((e, i) => (
          <li key={i} className={e.directory ? 'dir' : ''}>
            <Icon path={e.directory ? 'M3 5H10L12 8H21V20H3Z' : 'M5 2H14L19 7V22H5Z M14 2V7H19'} />
            <span title={e.name}>{e.name}</span><small>{e.directory ? '' : kb(e.size)}{e.encrypted ? ' · locked' : ''}</small>
          </li>
        ))}
      </ul>
      {entries.length > shown.length && <small className="cut">and {(entries.length - shown.length).toLocaleString('en-US')} more entries</small>}
    </div>
  );
}

/** The viewer for the shown file. */
export function Viewer({ file, media, facts, setLive, onMedia }: { file: File; media: Media; facts?: Facts; setLive: (l: Live) => void; onMedia?: (el: HTMLMediaElement | null) => void }) {
  const [url, setUrl] = useState('');
  const canvas = useRef<HTMLCanvasElement>(null);
  const [problem, setProblem] = useState('');
  useEffect(() => {
    const u = URL.createObjectURL(file);
    setUrl(u);
    setProblem('');
    if (media === 'image') {
      let current = true;
      previewImage(file).then((img) => {
        const c = canvas.current;
        if (!c || !current) return img.close();
        c.width = img.width; c.height = img.height;
        c.getContext('2d')!.drawImage(img, 0, 0);
        setLive({ width: img.width, height: img.height });
        img.close();
      }).catch(() => current && setProblem('No preview for this image, but it can still be processed.'));
      return () => { current = false; URL.revokeObjectURL(u); };
    }
    return () => URL.revokeObjectURL(u);
  }, [file, media]);
  const ext = formatLabel(file.name);
  const tile = (text: string) => <div className="tile" data-kind="file"><b>{ext}</b><small>{text}</small></div>;
  if (problem) return tile(problem);
  if (media === 'image') return <canvas ref={canvas} aria-label={'Preview of ' + file.name} />;
  if (media === 'video') {
    return <video ref={onMedia} src={url} controls preload="metadata" onLoadedMetadata={(e) => setLive({ width: e.currentTarget.videoWidth, height: e.currentTarget.videoHeight, duration: e.currentTarget.duration })} />;
  }
  if (media === 'audio') {
    return <div className="tile" data-kind="audio"><b>{ext}</b><audio ref={onMedia} src={url} controls preload="metadata" onLoadedMetadata={(e) => setLive({ duration: e.currentTarget.duration })} /></div>;
  }
  if (media === 'pdf') {
    return <div className="pdfBox"><iframe src={url} title={file.name} /><a className="cut" href={url} target="_blank" rel="noreferrer">Can't see the pages? Open the PDF in a new tab ↗</a></div>;
  }
  if (!facts) return <div className="tile"><small>Reading the file…</small></div>;
  if (facts.grid) return <Sheet grid={facts.grid} />;
  if (facts.zip) return <Entries facts={facts} />;
  if (facts.text) {
    return <pre className="peek">{facts.text.head || 'This file has no text.'}{facts.text.more && '\n…'}</pre>;
  }
  return tile(facts.note ?? 'No preview for this kind of file. It can still be processed.');
}

export const kindOf = (media: Media, facts?: Facts) => (facts?.grid ? 'table' : facts?.zip ? 'zip' : facts?.text ? 'text' : media);

interface PreviewProps {
  file: File;
  onPick: (id: string) => void;
  canPick: (id: string) => boolean;
  /** Shown instead of the plain viewer: the live result of the chosen action. */
  stage?: (setLive: (l: Live) => void) => React.ReactNode;
  /** Under the viewer: a timeline or the pages, for the chosen action. */
  below?: React.ReactNode;
  onMedia?: (el: HTMLMediaElement | null) => void;
}

/** The shown file: viewer (or the live result), the action's own controls, then what was found in it. */
export function Preview({ file, onPick, canPick, stage, below, onMedia }: PreviewProps) {
  const media = fileMedia(file);
  const [facts, setFacts] = useState<Facts>();
  const [live, setLive] = useState<Live>({});
  useEffect(() => {
    let current = true;
    setFacts(undefined);
    setLive({});
    inspect(file, media, true).then((f) => { if (current) setFacts(f); });
    return () => { current = false; };
  }, [file, media]);
  const rows = details(file, media, facts, live);
  const m = facts?.metadata;
  return (
    <div className="preview appear">
      <div id="quickPreview" data-kind={kindOf(media, facts)} data-file={file.name} data-ready={facts ? '' : undefined} data-live={stage ? '' : undefined}>
        {stage ? stage(setLive) : <Viewer file={file} media={media} facts={facts} setLive={setLive} onMedia={onMedia} />}
      </div>
      {below}
      <dl className="facts" id="quickFacts">
        {rows.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}
      </dl>
      {facts?.note && <small className="cut">{facts.note}</small>}
      {m?.state === 'found' && (m.gps || m.camera) && (
        <p className="alert" id="metaAlert">
          <b>{m.gps ? 'This photo carries a GPS location.' : 'This photo carries camera details.'}</b> Anyone you send it to can read them.
          {canPick('privacy') && <> <button className="link" onClick={() => onPick('privacy')}>Remove metadata</button></>}
        </p>
      )}
    </div>
  );
}
