/**
 * What the last export made, in a tray under the canvas: the files of every output, their size
 * against the upload, a viewer for one file, and downloads. The ZIP is read in the browser.
 */
import { useEffect, useMemo, useState } from 'react';
import { download } from '../shared/api';
import { Icon } from '../shared/ui';
import { asFile, mimeOf } from '../start/files';
import { formatLabel, formatOf, kb } from '../start/format';
import { readZipBlob, readZipDirectory, type ZipEntry } from '../start/zipread';
import { ui } from './icons';
import { useEditor, type Results as Made } from './store';

interface Item { path: string; name: string; size: number; entry?: ZipEntry }

const pictures = new Set(['png', 'jpeg', 'webp', 'gif', 'avif', 'bmp', 'svg']);
const texts = new Set(['txt', 'md', 'csv', 'tsv', 'json']);

/** "64% smaller", "2.3× larger". */
function change(before: number, after: number): { text: string; good: boolean } | null {
  if (!before || !after) return null;
  const r = after / before;
  if (Math.abs(1 - r) < 0.01) return { text: 'same size', good: true };
  if (r < 1) return { text: Math.round((1 - r) * 100) + '% smaller', good: true };
  return { text: (r >= 2 ? r.toFixed(1) + '× ' : Math.round((r - 1) * 100) + '% ') + 'larger', good: false };
}

/** The bytes of one item: the entry of the ZIP, or the whole result. */
async function bytesOf(made: Made, item: Item): Promise<File | null> {
  const data = item.entry ? await readZipBlob(made.blob, item.entry) : made.blob;
  return data && asFile(new Blob([data], { type: mimeOf(item.name) }), item.name);
}

function Thumb({ made, item }: { made: Made; item: Item }) {
  const [url, setUrl] = useState('');
  const picture = pictures.has(formatOf(item.name)) && item.size < 20 * 1024 ** 2;
  useEffect(() => {
    if (!picture) return;
    let u = '', live = true;
    void bytesOf(made, item).then((f) => { if (f && live) setUrl(u = URL.createObjectURL(f)); }).catch(() => undefined);
    return () => { live = false; if (u) URL.revokeObjectURL(u); };
  }, [made, item, picture]);
  return <span className="thumb">{url ? <img src={url} alt="" /> : <b>{formatLabel(item.name).slice(0, 4)}</b>}</span>;
}

/** One file of the result, shown by kind: picture, player, PDF page or text. */
function Viewer({ file }: { file: File }) {
  const [url, setUrl] = useState('');
  const [text, setText] = useState<string | null>(null);
  const kind = formatOf(file.name);
  useEffect(() => {
    const u = URL.createObjectURL(file);
    setUrl(u);
    setText(null);
    if (texts.has(kind)) void file.slice(0, 200_000).text().then(setText);
    return () => URL.revokeObjectURL(u);
  }, [file, kind]);
  if (!url) return null;
  const type = file.type;
  if (pictures.has(kind)) return <img src={url} alt={file.name} />;
  if (type.startsWith('video/')) return <video src={url} controls />;
  if (type.startsWith('audio/')) return <audio src={url} controls />;
  if (kind === 'pdf') return <iframe src={url} title={file.name} />;
  if (text !== null) return <pre>{text}{file.size > 200_000 ? '\n…' : ''}</pre>;
  return <small>No preview for {formatLabel(file.name)} files · download it to open it.</small>;
}

export function ResultsTray() {
  const made = useEditor((s) => s.results);
  const [items, setItems] = useState<Item[] | null>(null);
  const [open, setOpen] = useState<{ item: Item; file: File } | null>(null);
  const zip = !!made && /\.zip$/i.test(made.name);

  useEffect(() => {
    let live = true;
    setOpen(null);
    setItems(null);
    if (!made) return;
    if (!zip) { setItems([{ path: made.name, name: made.name, size: made.blob.size }]); return; }
    readZipDirectory(made.blob)
      .then((all) => live && setItems(all.filter((e) => !e.directory).map((e) => ({ path: e.name, name: e.name.split('/').pop()!, size: e.size, entry: e }))))
      .catch(() => live && setItems([]));
    return () => { live = false; };
  }, [made, zip]);

  /** Files by output: ZIP folder n is output n when several outputs made files. */
  const sections = useMemo(() => {
    if (!made || !items) return [];
    const producing = made.outputs.filter((o) => o.done);
    const folders = items.some((i) => /^\d+\//.test(i.path));
    const by = new Map<string, Item[]>();
    for (const i of items) {
      const n = folders ? +i.path.split('/')[0] : 0;
      const title = folders ? made.outputs[n - 1]?.name ?? 'Folder ' + n : producing.length === 1 ? producing[0].name : 'Files';
      by.set(title, [...(by.get(title) ?? []), i]);
    }
    return [...by];
  }, [made, items]);

  if (!made) return null;
  const close = () => useEditor.setState({ results: null });
  const show = async (item: Item) => {
    if (open?.item === item) return setOpen(null);
    const file = await bytesOf(made, item);
    if (file) setOpen({ item, file });
  };
  const diff = change(made.input, made.blob.size);
  return (
    <section id="results" aria-label="Export results">
      <div className="resultsHead">
        <h2>Results</h2>
        <span className="sum" id="resultsSum">
          {made.count} {made.count === 1 ? 'file' : 'files'} · {kb(made.blob.size)}{made.input ? ' from ' + kb(made.input) : ''}
          {diff && <em className={diff.good ? 'good' : 'bad'}>{diff.text}</em>}
        </span>
        <span className="spacer" />
        <button id="resultsZip" className="ghost" onClick={() => download(made.blob, made.name)}><Icon path={ui.save} />{zip ? 'Download ZIP' : 'Download'}</button>
        <button id="resultsClose" className="icon" aria-label="Close results" title="Close · Esc" onClick={close}><Icon path={ui.close} /></button>
      </div>
      <div className="resultsBody">
        <div className="resultsList">
          {!items && <small>Reading the result…</small>}
          {sections.map(([title, list]) => (
            <div key={title}>
              <div className="label"><span>{title}</span><span>· {list.length} {list.length === 1 ? 'file' : 'files'}</span></div>
              <ul>
                {list.slice(0, 300).map((i) => (
                  <li key={i.path}>
                    <button className="resultFile" aria-current={open?.item === i} title={i.path} onClick={() => void show(i)}>
                      <Thumb made={made} item={i} />
                      <span className="name">{i.name}</span>
                      <small>{formatLabel(i.name)} · {kb(i.size)}</small>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
        {open && (
          <div className="viewer" id="resultView">
            <div className="viewerHead">
              <b title={open.item.path}>{open.item.name}</b>
              <button className="ghost" id="resultDownload" onClick={() => download(open.file, open.file.name)}><Icon path={ui.save} />Download</button>
              <button className="icon" aria-label="Close preview" onClick={() => setOpen(null)}><Icon path={ui.close} /></button>
            </div>
            <div className="viewerBody"><Viewer file={open.file} /></div>
          </div>
        )}
      </div>
    </section>
  );
}
