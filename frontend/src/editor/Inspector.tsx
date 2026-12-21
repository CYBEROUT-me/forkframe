import { useEffect, useRef, useState } from 'react';
import { MEDIA, faceStyles, fileDefs, kinds, languages, mediaLabels, takes } from '../graph/catalog';
import { runsInBrowser } from '../local/support';
import { ServerOnly } from '../shared/ServerOnly';
import { SITE } from '../shared/site';
import { RATIOS, detached, eligible, fileType, find, heightFor, isTuned, label, mediaType, rootOf, widthFor } from '../graph/model';
import type { FileStep, GraphNode, Media } from '../graph/types';
import { Icon, Input, Select } from '../shared/ui';
import { CropEditor } from './Crop';
import { comparable, describe, dimensions, thumbnail, trace } from './preview';
import {
  add, batchFor, deletePicked, itemFor, link, pick, resetSources, selectedNode, slotOf, unlink, updateNode, useEditor,
} from './store';

export interface InspectorProps {
  onCompare: () => void;
  onChooseFiles: (sourceId: number) => void;
}

const fmtOptions: [string, string][] = ([['webp', 'WebP'], ['jpeg', 'JPEG'], ['png', 'PNG'], ['avif', 'AVIF'], ['gif', 'GIF']] as [string, string][])
  // The site's browsers cannot write AVIF yet.
  .filter(([v]) => !SITE || v !== 'avif');
const positions: [string, string][] = [['br', 'Bottom right'], ['bl', 'Bottom left'], ['tr', 'Top right'], ['tl', 'Top left'], ['center', 'Center'], ['tile', 'Tiled']];
const batchLabels: Record<string, string> = {
  extensions: 'Extensions · pdf, jpg', contains: 'Name contains', pattern: 'Name pattern', order: 'Sort by', reverse: 'Descending ',
  dpi: 'Resolution · DPI', pages: 'Pages · blank for all, or 1, 3-5', fmt: 'Save as',
  keep: 'Pages in order · blank for all, or 3, 1-2, 5-1', rotate: 'Rotate clockwise',
  lang: 'Language of the text', emails: 'Email addresses ', phones: 'Phone numbers ', cards: 'Card numbers and IBAN ',
  words: 'Also hide · names or words, comma-separated', style: 'Hide with', pdfa: 'PDF/A for archives ',
};
const choices: Record<string, [string, string][]> = {
  order: [['Name', 'Name'], ['Size', 'Size'], ['Extension', 'Extension']],
  fmt: [['xlsx', 'Excel · XLSX'], ['csv', 'CSV · UTF-8'], ['json', 'JSON · list of rows']],
  lang: languages,
  style: faceStyles,
  rotate: [['0', 'No rotation'], ['90', '90°'], ['180', '180°'], ['270', '270° · 90° counterclockwise']],
};
const checks = ['reverse', 'emails', 'phones', 'cards', 'pdfa'];
const ruleOptions: [string, string][] = [['type', 'File type is…'], ['wide', 'Landscape image'], ['portrait', 'Portrait image'], ['square', 'Square image'], ['width', 'Image width at least…']];

function hintFor(n: GraphNode): string {
  if (n.type === 'src') return 'Takes any files: images, video, audio, PDF, ZIP and others. Each card after it takes only the types it can process.';
  if (n.type === 'gate') return 'Green follows If. Orange follows Else. Select the next card to change its branch.';
  if (fileType(n.type)) return fileDefs[n.type as FileStep].hint;
  if (n.type === 'frame') return 'Takes video. Add image steps after this frame, then Encode.';
  if (mediaType(n.type)) return 'Takes ' + takes(n.type) + ' and renders it with FFmpeg ' + (SITE ? 'in Forkframe Cloud.' : 'on the server.');
  if (n.type === 'out') return 'Takes images and encodes them ' + (!SITE ? 'on the server' : runsInBrowser(n) ? 'in your browser' : 'in Forkframe Cloud') + '. Add a step to insert it before encoding.';
  if (n.type === 'crop') return 'Cuts the image to the box. Values are percent of the image that arrives here, so the box fits every file of a batch.';
  return 'Takes images. Add a step after this card. To branch, add an output or duplicate a step.';
}

/** Settings and preview of the selected card, and the files of its source. */
export function Inspector({ onCompare, onChooseFiles }: InspectorProps) {
  const s = useEditor();
  const g = s.graph;
  const n = selectedNode();
  const [live, setLive] = useState<Partial<GraphNode> | undefined>();
  const preview = useRef<HTMLCanvasElement>(null);
  const player = useRef<HTMLVideoElement>(null);
  const rev = s.revision;

  useEffect(() => setLive(undefined), [n.id, rev]);
  const cropping = n.type === 'crop' && trace(n).kind === 'image';
  useEffect(() => {
    if (preview.current && !cropping) thumbnail(preview.current, n, 512, live);
  }, [n, g, rev, live, cropping]);

  const set = (values: Partial<GraphNode>) => updateNode(n.id, values);
  const root = rootOf(n, g);
  const batch = batchFor(n);
  const item = itemFor(n);
  const t = trace(n, live);
  const playable = !!item?.url && (n.type === 'src' || mediaType(n.type));
  useEffect(() => { if (!playable) player.current?.pause(); }, [playable]);

  const info = t.kind === 'image' ? dimensions(t) + ' px · ' + (n.type === 'out' ? n.fmt!.toUpperCase() : 'Preview')
    : t.kind === 'file' ? t.name + (t.note ? ' · ' + t.note : '') : t.kind === 'skipped' ? 'Skipped for ' + (item?.name ?? 'this file') + ' · ' + t.reason : t.text;
  const counter = batch?.files.length ? batch.index + 1 + ' / ' + batch.files.length : root.id ? 'No files' : 'Sample';

  const parents = g.nodes.filter((p) => { try { return eligible(n, p, g); } catch { return false; } });
  const loose = detached(n, g);
  const unconnected = n.parent == null;
  const parentGate = find(g, n.parent)?.type === 'gate';
  const amount = live?.amount ?? n.amount;
  const radius = live?.radius ?? n.radius;
  const quality = live?.q ?? n.q;

  return (
    <aside aria-label="Inspector">
      <div className="inspectorHead">
        <i className="chip" style={{ '--c': kinds[n.type].color } as React.CSSProperties}><Icon type={n.type} /></i>
        <div>
          <h2 id="heading">{label(n, g)}</h2>
          <small>{n.type === 'src' ? describe(n) : 'Takes ' + takes(n.type)}</small>
        </div>
      </div>
      {SITE && !runsInBrowser(n) && <ServerOnly what={n.type === 'out' ? n.fmt!.toUpperCase() + ' output' : 'This step'} />}
      <div className="previewHead"><span className="label">Preview</span><small id="counter">{counter}</small></div>
      <video id="player" ref={player} controls hidden={!playable} src={playable ? item!.url! : undefined} />
      {cropping
        ? <CropEditor n={n} live={live} setLive={setLive} commit={set} />
        : <>
          <div className="frame"><canvas id="preview" ref={preview} /></div>
          <div id="info">{info}</div>
        </>}
      <button id="compare" hidden={!comparable(n)} onClick={onCompare}>Compare with the original <kbd>B</kbd></button>
      <div id="edit">
        <div id="flow">
          {n.type === 'gate' && <>
            <label>Test
              <Select value={n.rule!} revision={rev} options={ruleOptions}
                onCommit={(e) => set({ rule: e.value as GraphNode['rule'], media: n.media ?? 'image', limit: n.limit ?? 1080 })} />
            </label>
            {n.rule === 'type' && <label>File type
              <Select id="gateMedia" value={n.media!} revision={rev} options={MEDIA.map((m) => [m, mediaLabels[m]])} onCommit={(e) => set({ media: e.value as Media })} />
            </label>}
            {n.rule === 'width' && <label>Minimum width
              <Input type="number" min={1} max={50000} value={n.limit!} revision={rev} onCommit={(e) => set({ limit: +e.value })} />
            </label>}
          </>}
          {parentGate && <label>Branch
            <Select value={n.lane ?? 'if'} revision={rev} options={[['if', 'If · matches'], ['else', 'Else · other files']]} onCommit={(e) => set({ lane: e.value as 'if' | 'else' })} />
          </label>}
          {n.type === 'src' && <button id="chooseFiles" onClick={() => onChooseFiles(n.id)}>Choose files for this source</button>}
        </div>
        <div id="mediaSettings">
          {mediaType(n.type) && <MediaFields n={n} player={player} />}
          {fileType(n.type) && Object.keys(fileDefs[n.type as FileStep].params).map((key) => (
            <label key={key}>{batchLabels[key]}
              {choices[key]
                ? <Select id={'batch-' + key} value={String(n[key as keyof GraphNode])} revision={rev} options={choices[key]} onCommit={(e) => set({ [key]: key === 'rotate' ? +e.value : e.value })} />
                : checks.includes(key)
                  ? <Input id={'batch-' + key} type="checkbox" value={!!n[key as keyof GraphNode]} revision={rev} onCommit={(e) => set({ [key]: e.checked })} />
                  : key === 'dpi'
                    ? <Input id="batch-dpi" type="number" min={36} max={300} value={n.dpi!} revision={rev} onCommit={(e) => set({ dpi: +e.value })} />
                    : <Input id={'batch-' + key} maxLength={key === 'words' ? 300 : 100} value={String(n[key as keyof GraphNode] ?? '')} revision={rev} onCommit={(e) => set({ [key]: e.value })} />}
            </label>
          ))}
        </div>
        {n.type === 'size' && <div id="sizing">
          <div className="row">
            <label>Width · px<Input id="w" type="number" min={1} max={4096} value={n.w!} revision={rev}
              onCommit={(e) => set(n.ratio ? { w: +e.value, h: heightFor(n.ratio, +e.value) } : { w: +e.value })} /></label>
            <label>Height · px<Input id="h" type="number" min={1} max={4096} value={n.h!} revision={rev}
              onCommit={(e) => set(n.ratio ? { h: +e.value, w: widthFor(n.ratio, +e.value) } : { h: +e.value })} /></label>
          </div>
          <label>Aspect ratio<Select id="ratio" value={n.ratio ?? ''} revision={rev}
            options={[['', 'Free'], ...RATIOS.map((r): [string, string] => [r, r])]}
            onCommit={(e) => set(e.value ? { ratio: e.value as GraphNode['ratio'], h: heightFor(e.value, n.w!) } : { ratio: undefined })} /></label>
          <label>Framing<Select id="mode" value={n.fit!} revision={rev} options={[['contain', 'Fit inside · preserve ratio'], ['cover', 'Fill · center crop']]} onCommit={(e) => set({ fit: e.value as GraphNode['fit'] })} /></label>
        </div>}
        {n.type === 'out' && <div id="encoding">
          <label>Format<Select id="fmt" value={n.fmt!} revision={rev} options={fmtOptions} onCommit={(e) => set({ fmt: e.value })} /></label>
          {n.fmt !== 'png' && n.fmt !== 'gif' && <label id="quality">Quality <b id="percent">{quality}%</b>
            <Input id="q" type="range" min={1} max={100} value={n.q!} revision={rev}
              onInput={(e) => setLive({ q: +e.currentTarget.value })} onCommit={(e) => set({ q: +e.value })} />
          </label>}
        </div>}
        {isTuned(n.type) && <div id="adjust">
          <label htmlFor="amount">Intensity <b id="value">{amount}%</b></label>
          <Input id="amount" type="range" min={0} max={200} value={n.amount!} revision={rev}
            onInput={(e) => setLive({ amount: +e.currentTarget.value })} onCommit={(e) => set({ amount: +e.value })} />
        </div>}
        {n.type === 'bg' && <label id="colorBox">Background color<Input type="color" id="tint" value={n.color!} revision={rev} onCommit={(e) => set({ color: e.value })} /></label>}
        {n.type === 'blur' && <div id="blurBox">
          <label htmlFor="radius">Radius <b id="radiusValue">{radius} px</b></label>
          <Input id="radius" type="range" min={1} max={100} value={n.radius!} revision={rev}
            onInput={(e) => setLive({ radius: +e.currentTarget.value })} onCommit={(e) => set({ radius: +e.value })} />
        </div>}
        {n.type === 'watermark' && <div id="markBox">
          <label>Text<Input id="markText" maxLength={60} value={n.text!} revision={rev} onCommit={(e) => set({ text: e.value.trim() })} /></label>
          <div className="row">
            <label title="Text height as a percentage of the shorter image side">Size · %<Input id="markSize" type="number" min={1} max={50} value={n.size!} revision={rev} onCommit={(e) => set({ size: +e.value })} /></label>
            <label>Opacity · %<Input id="markOpacity" type="number" min={0} max={100} value={n.opacity!} revision={rev} onCommit={(e) => set({ opacity: +e.value })} /></label>
          </div>
          <div className="row">
            <label>Position<Select id="markPos" value={n.pos!} revision={rev} options={positions} onCommit={(e) => set({ pos: e.value as GraphNode['pos'] })} /></label>
            <label>Color<Input type="color" id="markColor" value={n.color!} revision={rev} onCommit={(e) => set({ color: e.value })} /></label>
          </div>
        </div>}
        <p id="hint">{loose ? 'Not connected · runs skip this card. Drag from a card’s output port to its input, or choose an input below.' : hintFor(n)}</p>
        {!!n.id && n.type !== 'src' && <label id="parentBox">Input
          <Select id="parent" value={n.parent ?? ''} revision={rev}
            options={[...(unconnected ? [['', 'Not connected'] as [string, string]] : []), ...parents.map((p): [string, string] => [String(p.id), label(p, g)])]}
            onCommit={(e) => (e.value === '' ? unlink(n.id) : link(n.id, +e.value))} />
        </label>}
        <div className="actions">
          <button id="duplicate" disabled={!n.id || n.type === 'src' || n.type === 'gate'} onClick={() => add(n.type, true)}>Duplicate</button>
          <button className="danger" id="remove" disabled={!n.id} onClick={deletePicked}>Remove</button>
        </div>
      </div>
      <section className="group">
        <div className="filesHead"><span className="label">Source files</span><button id="reset" className="ghost" onClick={resetSources} title="Back to the sample image">Reset</button></div>
        <div id="list">
          {batch?.files.map((f, i) => <button key={i} className={i === batch.index ? 'chosen' : ''} onClick={() => void pick(slotOf(root), i)}>{f.name}</button>)}
          {!batch?.files.length && <small>{root.id ? 'No files yet' : 'The sample image · drop files anywhere'}</small>}
        </div>
      </section>
    </aside>
  );
}

function MediaFields({ n, player }: { n: GraphNode; player: React.RefObject<HTMLVideoElement | null> }) {
  const rev = useEditor((s) => s.revision);
  const set = (values: Partial<GraphNode>) => updateNode(n.id, values);
  const number = (key: 'start' | 'end' | 'width' | 'crf' | 'volume', title: string, step = '1') => (
    <label>{title}<Input id={'av-' + key} type="number" step={step} min={0} value={n[key]!} revision={rev} onCommit={(e) => set({ [key]: +e.value })} /></label>
  );
  const check = (key: 'mute' | 'normalize', title: string) => (
    <label>{title}<Input id={'av-' + key} type="checkbox" value={!!n[key]} revision={rev} onCommit={(e) => set({ [key]: e.checked })} /></label>
  );
  const gif = n.type === 'video' && n.fmt === 'gif';
  return <>
    {number('start', n.type === 'frame' ? 'Frame time · seconds' : 'Start · seconds', '0.01')}
    <button onClick={() => set({ start: +(player.current?.currentTime ?? 0).toFixed(3) })}>Use playhead</button>
    {n.type !== 'frame' && <>
      {number('end', 'End · 0 for full length', '0.01')}
      <label>Format<Select id="av-fmt" value={n.fmt!} revision={rev}
        options={(n.type === 'audio' ? ['mp3', 'wav', 'm4a'] : ['mp4', 'webm', 'gif']).map((f) => [f, f === 'gif' ? 'GIF · animated, no sound' : f.toUpperCase()])}
        onCommit={(e) => set({ fmt: e.value })} /></label>
      {n.type === 'video' && (gif ? number('width', 'Width · even px, 0 for up to 480') : <>
        {number('width', 'Width · even px, 0 for original')}
        {number('crf', 'Compression · 16–38')}
        {check('mute', 'Mute ')}
      </>)}
      {!n.mute && !gif && <>
        {number('volume', 'Volume · 0–200%')}
        {check('normalize', 'Normalize to −16 LUFS ')}
      </>}
    </>}
  </>;
}
