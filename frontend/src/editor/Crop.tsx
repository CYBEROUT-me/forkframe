/**
 * Crop in the inspector: the image that reaches the card with a box over it. Drag the box to move it,
 * its handles to resize it; aspect presets lock the ratio in pixels. Values are percent of that image.
 */
import { useEffect, useRef } from 'react';
import { cropOk } from '../graph/model';
import type { GraphNode } from '../graph/types';
import { cropBox, paint } from '../render/canvas';
import { Input } from '../shared/ui';
import { input } from './preview';
import { useEditor } from './store';

import { ASPECTS, HANDLES, at, drag, largest, parts, round, tidy, type Box } from '../render/crop';

export { ASPECTS, largest, tidy };

export function CropEditor({ n, live, setLive, commit }: {
  n: GraphNode; live?: Partial<GraphNode>; setLive: (v: Partial<GraphNode> | undefined) => void; commit: (v: Partial<GraphNode>) => void;
}) {
  const rev = useEditor((s) => s.revision);
  const canvas = useRef<HTMLCanvasElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const source = input(n);
  const box: Box = { left: n.left!, top: n.top!, w: n.w!, h: n.h!, ...(live as Partial<Box>) };
  const ratio = n.ratio && ASPECTS.includes(n.ratio) ? n.ratio : undefined;

  useEffect(() => { if (canvas.current && source) paint(canvas.current, source.canvas); });

  if (!source) return null;
  const { width, height } = source;
  const f = ratio ? (() => { const [a, b] = parts(ratio); return (width / height) * (b / a); })() : null;
  const out = cropBox(width, height, box);

  const start = (handle: string) => (e: React.PointerEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const rect = stage.current!.getBoundingClientRect(), from = box;
    let last = from;
    const move = (m: PointerEvent) => {
      last = drag(from, handle, (m.clientX - e.clientX) / rect.width * 100, (m.clientY - e.clientY) / rect.height * 100, f);
      setLive(tidy(last));
    };
    const up = () => {
      removeEventListener('pointermove', move);
      removeEventListener('pointerup', up);
      const next = tidy(last);
      if (cropOk(next)) commit(next); else setLive(undefined);
    };
    addEventListener('pointermove', move);
    addEventListener('pointerup', up);
  };

  /** A typed value: the box keeps its ratio and stays inside the image. */
  const typed = (key: keyof Box, value: number) => {
    if (!Number.isFinite(value)) return setLive(undefined);
    const next = { ...box, [key]: value };
    if (f && key === 'w') next.h = value * f;
    if (f && key === 'h') next.w = value / f;
    commit(tidy(next));
  };
  const field = (key: keyof Box, title: string, min: number) => (
    <label>{title}<Input id={'crop-' + key} type="number" step={0.1} min={min} max={100} value={round(box[key])} revision={rev}
      onCommit={(e) => typed(key, parseFloat(e.value))} /></label>
  );

  return (
    <div id="cropping">
      <div className="frame" style={{ padding: 10 }}>
        <div className="cropStage" ref={stage} style={{ aspectRatio: width + ' / ' + height, width: `min(100%, ${(200 * width) / height}px)` }}>
          <canvas id="preview" ref={canvas} />
          <div className="cropBox" role="group" aria-label="Crop box"
            style={{ left: box.left + '%', top: box.top + '%', width: box.w + '%', height: box.h + '%' }} onPointerDown={start('')}>
            {HANDLES.map((h) => (
              <i key={h} data-h={h} style={{ left: at[h][0] + '%', top: at[h][1] + '%' }} onPointerDown={start(h)} />
            ))}
          </div>
        </div>
      </div>
      <div id="info">{out.width} × {out.height} px of {width} × {height}</div>
      <div className="aspects" role="group" aria-label="Aspect ratio">
        <button aria-pressed={!ratio} onClick={() => commit({ ratio: undefined })}>Free</button>
        {ASPECTS.map((r) => (
          <button key={r} data-ratio={r} aria-pressed={ratio === r} onClick={() => commit({ ratio: r, ...largest(r, width, height) })}>{r}</button>
        ))}
      </div>
      <div id="cropFields">
        {field('left', 'Left · %', 0)}
        {field('top', 'Top · %', 0)}
        {field('w', 'Width · %', 1)}
        {field('h', 'Height · %', 1)}
      </div>
      <button id="cropReset" onClick={() => commit({ left: 0, top: 0, w: 100, h: 100, ratio: undefined })}>Whole image</button>
    </div>
  );
}
