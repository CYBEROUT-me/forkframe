/**
 * Seeing an action before running it: a live before/after of images (drawn in the browser),
 * a timeline to choose the part of a video or audio file, and the pages of a PDF to pick and order.
 */
import { useEffect, useRef, useState } from 'react';
import { previewImage } from '../editor/files';
import { chain } from '../graph/model';
import { cropBox, draw, execute, measure, paint, toBlob } from '../render/canvas';
import { HANDLES, at as handleAt, drag, ratioFactor, tidy, type Box } from '../render/crop';
import { runWorkflow } from '../shared/run';
import { duration as clock, formatOf, kb } from './format';
import { encodable, readPages, writePages, type ImagePlan } from './live';
import { readZipBlob, readZipDirectory } from './zipread';

const SIDE = 1600;

/** Choosing the part of the image to keep: the original with a box to move and resize. */
export interface Cropping {
  box: Box;
  ratio: string | null;
  onBox: (b: Box) => void;
}

function CropFrame({ bitmap, crop }: { bitmap: ImageBitmap; crop: Cropping }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const [live, setLive] = useState<Box | null>(null);
  useEffect(() => { if (canvas.current) paint(canvas.current, draw(bitmap, { w: SIDE, h: SIDE, fit: 'contain' }).c); }, [bitmap]);
  const { width, height } = bitmap;
  const box = live ?? crop.box;
  const f = crop.ratio ? ratioFactor(crop.ratio, width, height) : null;
  const start = (handle: string) => (e: React.PointerEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const rect = stage.current!.getBoundingClientRect(), from = box;
    let last = from;
    const move = (m: PointerEvent) => {
      last = tidy(drag(from, handle, (m.clientX - e.clientX) / rect.width * 100, (m.clientY - e.clientY) / rect.height * 100, f));
      setLive(last);
    };
    const up = () => {
      removeEventListener('pointermove', move);
      removeEventListener('pointerup', up);
      setLive(null);
      crop.onBox(last);
    };
    addEventListener('pointermove', move);
    addEventListener('pointerup', up);
  };
  const out = cropBox(width, height, box);
  return (
    <figure className="live cropping">
      <div className="cropWrap">
        <div className="cropStage" ref={stage} style={{ aspectRatio: width + ' / ' + height, width: `min(100%, ${(560 * width) / height}px)` }}>
          <canvas ref={canvas} aria-label="The whole image" />
          <div className="cropBox" id="homeCropBox" role="group" aria-label="Part to keep"
            style={{ left: box.left + '%', top: box.top + '%', width: box.w + '%', height: box.h + '%' }} onPointerDown={start('')}>
            {HANDLES.map((h) => <i key={h} data-h={h} style={{ left: handleAt[h][0] + '%', top: handleAt[h][1] + '%' }} onPointerDown={start(h)} />)}
          </div>
        </div>
      </div>
      <figcaption><span className="dot" aria-hidden="true" />Crop<span id="cropSize">{out.width} × {out.height} px of {width} × {height}</span>
        <span className="space" /><small>Drag the box or its handles</small></figcaption>
    </figure>
  );
}

/** The shown image before and after the action, redrawn as settings change. */
export function LiveImage({ file, plan, onSize, crop }: { file: File; plan: ImagePlan; onSize?: (s: { width: number; height: number }) => void; crop?: Cropping }) {
  const [bitmap, setBitmap] = useState<ImageBitmap | null>(null);
  const [problem, setProblem] = useState('');
  const before = useRef<HTMLCanvasElement>(null);
  const after = useRef<HTMLCanvasElement>(null);
  const [at, setAt] = useState(50);
  const [sameShape, setSameShape] = useState(true);
  const [showOriginal, setShowOriginal] = useState(false);
  const [estimate, setEstimate] = useState('');
  const [size, setSize] = useState('');

  useEffect(() => {
    let live = true, img: ImageBitmap | null = null;
    setBitmap(null);
    setProblem('');
    previewImage(file).then((b) => { img = b; if (live) { setBitmap(b); onSize?.({ width: b.width, height: b.height }); } else b.close(); })
      .catch(() => live && setProblem('No preview for this image, but it can still be processed.'));
    return () => { live = false; img?.close(); };
  }, [file]);

  useEffect(() => {
    if (!bitmap || !before.current) return;
    paint(before.current, draw(bitmap, { w: SIDE, h: SIDE, fit: 'contain' }).c);
  }, [bitmap, !!crop]);

  const key = JSON.stringify(plan);
  // The preview: quick, on a copy of at most 1600 px.
  useEffect(() => {
    if (!bitmap || !after.current) return;
    const frame = requestAnimationFrame(() => {
      const c = execute(bitmap, plan.steps, plan.fmt, SIDE, SIDE);
      paint(after.current!, c);
      const b = before.current!;
      setSameShape(Math.abs(c.width / c.height - b.width / b.height) < 0.02);
      setSize(measure(bitmap, plan.steps as never) + ' px');
      c.width = 1;
    });
    return () => cancelAnimationFrame(frame);
  }, [bitmap, key, !!crop]);

  // The size of the saved file: the whole image, encoded the way the server will, after a pause.
  useEffect(() => {
    setEstimate('');
    if (!bitmap) return;
    const fmt = plan.fmt ?? formatOf(file.name);
    const type = encodable[fmt];
    if (!type) return;
    let live = true;
    const timer = setTimeout(async () => {
      const c = execute(bitmap, plan.steps, fmt);
      const blob = await toBlob(c, type, plan.q / 100);
      c.width = 1;
      if (live && blob && blob.type === type) setEstimate('about ' + kb(blob.size) + ' as ' + fmt.toUpperCase());
    }, 450);
    return () => { live = false; clearTimeout(timer); };
  }, [bitmap, key]);

  if (problem) return <div className="tile"><small>{problem}</small></div>;
  if (crop && bitmap) return <CropFrame bitmap={bitmap} crop={crop} />;
  const compare = sameShape && plan.visible;
  return (
    <figure className="live" data-ready={bitmap ? '' : undefined}>
      <div className={'liveBox' + (compare ? ' compare' : '')} style={{ '--at': at + '%' } as React.CSSProperties}>
        <canvas ref={before} className="before" aria-label={'Original of ' + file.name} hidden={!compare && !showOriginal} />
        <canvas ref={after} className="after" id="liveAfter" aria-label={'Preview of the result for ' + file.name} hidden={!compare && showOriginal} />
        {compare && <>
          <i className="divider" aria-hidden="true" />
          <span className="tag left">Before</span><span className="tag right">After</span>
          <input type="range" min={0} max={100} value={at} aria-label="Compare before and after" onChange={(e) => setAt(+e.target.value)} />
        </>}
        {!bitmap && <small className="loading">Drawing the preview…</small>}
      </div>
      <figcaption>
        <span className="dot" aria-hidden="true" />Live preview
        {size && <span>{size}</span>}
        {estimate && <span id="liveEstimate">{estimate}</span>}
        <span className="space" />
        {!compare && plan.visible && (
          <button className="link" onClick={() => setShowOriginal(!showOriginal)}>{showOriginal ? 'Show the result' : 'Show the original'}</button>
        )}
        {compare && <small>Drag across to compare</small>}
      </figcaption>
    </figure>
  );
}

// ---------- Video and audio: the part to keep ----------

interface TimelineProps {
  media: HTMLMediaElement | null;
  start: number;
  /** 0 means to the end. Absent for a single moment (a frame). */
  end?: number;
  onChange: (start: number, end?: number) => void;
}

const tenth = (t: number) => Math.round(t * 10) / 10;

export function Timeline({ media, start, end, onChange }: TimelineProps) {
  const [length, setLength] = useState(0);
  const [now, setNow] = useState(0);
  const track = useRef<HTMLDivElement>(null);
  const stopAt = useRef<number | null>(null);
  const range = end !== undefined;

  useEffect(() => {
    if (!media) return;
    const meta = () => setLength(isFinite(media.duration) ? media.duration : 0);
    const tick = () => {
      setNow(media.currentTime);
      if (stopAt.current !== null && media.currentTime >= stopAt.current) { media.pause(); stopAt.current = null; }
    };
    meta();
    media.addEventListener('loadedmetadata', meta);
    media.addEventListener('durationchange', meta);
    media.addEventListener('timeupdate', tick);
    return () => {
      media.removeEventListener('loadedmetadata', meta);
      media.removeEventListener('durationchange', meta);
      media.removeEventListener('timeupdate', tick);
    };
  }, [media]);

  if (!media || !length) return null;
  const stop = range && end! > 0 ? Math.min(end!, length) : length;
  const pct = (t: number) => (Math.min(Math.max(t, 0), length) / length) * 100 + '%';
  const at = (x: number) => {
    const box = track.current!.getBoundingClientRect();
    return tenth(Math.min(Math.max((x - box.left) / box.width, 0), 1) * length);
  };
  const seek = (t: number) => { media.currentTime = t; setNow(t); };
  const drag = (which: 'start' | 'end') => (e: React.PointerEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const el = e.currentTarget as HTMLElement;
    el.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => {
      const t = at(ev.clientX);
      if (which === 'start') { const s = Math.min(t, range ? stop - 0.1 : length); onChange(Math.max(0, s), end); seek(s); }
      else { const v = Math.max(t, start + 0.1); onChange(start, v >= length - 0.05 ? 0 : v); seek(v); }
    };
    const up = () => { el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
  };
  const nudge = (which: 'start' | 'end') => (e: React.KeyboardEvent) => {
    const step = e.key === 'ArrowLeft' ? -(e.shiftKey ? 1 : 0.1) : e.key === 'ArrowRight' ? (e.shiftKey ? 1 : 0.1) : 0;
    if (!step) return;
    e.preventDefault();
    if (which === 'start') { const s = tenth(Math.min(Math.max(0, start + step), range ? stop - 0.1 : length)); onChange(s, end); seek(s); }
    else { const v = tenth(Math.min(Math.max(start + 0.1, stop + step), length)); onChange(start, v >= length - 0.05 ? 0 : v); seek(v); }
  };
  const play = () => { seek(start); stopAt.current = range ? stop : null; void media.play(); };

  return (
    <div className="timeline" id="timeline">
      <div className="track" ref={track} onPointerDown={(e) => seek(at(e.clientX))}>
        {range && <i className="kept" style={{ left: pct(start), width: `calc(${pct(stop)} - ${pct(start)})` }} />}
        <i className="now" style={{ left: pct(now) }} />
        <button className="handle start" style={{ left: pct(start) }} onPointerDown={drag('start')} onKeyDown={nudge('start')}
          aria-label={(range ? 'Start: ' : 'Frame at: ') + clock(start)} title="Drag, or use the arrow keys" />
        {range && <button className="handle end" style={{ left: pct(stop) }} onPointerDown={drag('end')} onKeyDown={nudge('end')}
          aria-label={'End: ' + clock(stop)} title="Drag, or use the arrow keys" />}
      </div>
      <div className="row">
        <small><b>{range ? clock(start) + ' – ' + clock(stop) : 'Frame at ' + start.toFixed(1) + ' s'}</b>{range && ' · ' + (stop - start).toFixed(1) + ' s kept'}</small>
        <span className="space" />
        <button className="link" id="startHere" onClick={() => { const t = tenth(media.currentTime); onChange(t, range && end! > 0 && end! <= t ? 0 : end); }}>
          {range ? 'Start here' : 'Use this moment'}
        </button>
        {range && <button className="link" id="endHere" onClick={() => { const t = tenth(media.currentTime); if (t > start) onChange(start, t >= length - 0.05 ? 0 : t); }}>End here</button>}
        {range && <button className="link" onClick={play}>Play the part</button>}
      </div>
    </div>
  );
}

// ---------- PDF pages: pick and order ----------

/** Small pictures of the pages, drawn once per file (by the server, or on the site by the browser). */
const thumbs = new WeakMap<File, Promise<string[]>>();
export const PAGE_LIMIT = 60;

function pagePictures(file: File, count: number): Promise<string[]> {
  let made = thumbs.get(file);
  if (!made) {
    const form = new FormData();
    form.append('graph', JSON.stringify(chain('Page pictures', [['pdfimg', { dpi: 36, pages: count > PAGE_LIMIT ? '1-' + PAGE_LIMIT : '' }], ['out', { fmt: 'jpeg', q: 70 }]])));
    form.append('files', file, file.name);
    made = runWorkflow(form, () => undefined).then(async (r) => {
      const entries = (await readZipDirectory(r.blob)).filter((e) => !e.directory).sort((a, b) => a.name.localeCompare(b.name));
      const urls: string[] = [];
      for (const e of entries) { const b = await readZipBlob(r.blob, e); if (b) urls.push(URL.createObjectURL(new Blob([b], { type: 'image/jpeg' }))); }
      return urls;
    });
    made.catch(() => thumbs.delete(file));
    thumbs.set(file, made);
  }
  return made;
}

interface PickerProps {
  file: File;
  count: number;
  spec: string;
  /** Order and repeats matter (PDF pages); otherwise a set (PDF to images). */
  ordered: boolean;
  rotate?: number;
  onSpec: (spec: string) => void;
}

export function PagePicker({ file, count, spec, ordered, rotate = 0, onSpec }: PickerProps) {
  const [pictures, setPictures] = useState<string[] | null>(null);
  const [failed, setFailed] = useState('');
  const [dragged, setDragged] = useState<number | null>(null);
  // "None": nothing chosen yet. Not a valid list, so it lives here until the first page is picked.
  const [none, setNone] = useState(false);
  useEffect(() => setNone(false), [spec]);
  useEffect(() => {
    let live = true;
    setPictures(null);
    setFailed('');
    pagePictures(file, count).then((p) => live && setPictures(p)).catch((e: Error) => live && setFailed(e.message));
    return () => { live = false; };
  }, [file, count]);

  const read = readPages(spec, count);
  // Blank means every page; as a set, PDF to images reads it the same way.
  const chosen = read ?? [];
  const list = none ? [] : ordered ? chosen : [...new Set(chosen)].sort((a, b) => a - b);
  const save = (pages: number[]) => onSpec(pages.length ? writePages(ordered ? pages : [...new Set(pages)].sort((a, b) => a - b), count) : '');
  const toggle = (p: number) => {
    if (list.includes(p)) {
      const rest = list.filter((x) => x !== p);
      if (rest.length) save(rest);
    } else save([...list, p]);
  };
  const shown = Math.min(count, PAGE_LIMIT);
  const pick = (test: (p: number) => boolean) => save(Array.from({ length: count }, (_, i) => i).filter(test));

  return (
    <div className="pages" id="pagePicker">
      <div className="row">
        <small>{read === null ? 'Fix the page list to see it here.' : (ordered ? 'Click pages to keep them; the numbers are the new order. Drag to reorder.' : 'Click pages to choose them.')}</small>
        <span className="space" />
        <button className="link" onClick={() => onSpec('')}>All</button>
        <button className="link" id="pagesNone" onClick={() => setNone(true)}>None</button>
        <button className="link" onClick={() => pick((p) => p % 2 === 0)}>Odd</button>
        <button className="link" onClick={() => pick((p) => p % 2 === 1)}>Even</button>
        {ordered && <button className="link" onClick={() => save([...list].reverse())}>Reverse</button>}
      </div>
      {failed && <small className="cut">{failed}</small>}
      <ol className="pageGrid">
        {Array.from({ length: shown }, (_, p) => {
          const order = list.indexOf(p);
          return (
            <li key={p}>
              <button className={'page' + (order >= 0 ? ' on' : '') + (dragged === p ? ' dragged' : '')} aria-pressed={order >= 0}
                aria-label={'Page ' + (p + 1) + (order >= 0 ? ', kept as ' + (order + 1) : '')} onClick={() => toggle(p)}
                draggable={ordered && order >= 0}
                onDragStart={(e) => { setDragged(p); e.dataTransfer.setData('application/x-forkframe-page', String(p)); e.dataTransfer.effectAllowed = 'move'; }}
                onDragEnd={() => setDragged(null)}
                onDragOver={(e) => { if (dragged !== null && order >= 0) { e.preventDefault(); e.stopPropagation(); } }}
                onDrop={(e) => {
                  if (dragged === null || order < 0) return;
                  e.preventDefault(); e.stopPropagation();
                  const next = list.filter((x) => x !== dragged);
                  next.splice(next.indexOf(p) + (list.indexOf(dragged) < order ? 1 : 0), 0, dragged);
                  save(next);
                  setDragged(null);
                }}>
                <span className="sheetPic">
                  {pictures?.[p] ? <img src={pictures[p]} alt="" style={rotate ? { transform: `rotate(${rotate}deg)` } : undefined} /> : <i />}
                </span>
                <small>{p + 1}</small>
                {order >= 0 && <b className="order">{ordered ? order + 1 : '✓'}</b>}
              </button>
            </li>
          );
        })}
      </ol>
      {count > shown && <small className="cut">Pictures for the first {PAGE_LIMIT} of {count} pages. Write later pages in the list.</small>}
      <small className="cut">Page pictures are drawn by this Forkframe server and not kept.</small>
    </div>
  );
}
