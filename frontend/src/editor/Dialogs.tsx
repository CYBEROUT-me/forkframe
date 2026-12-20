import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { draw, execute, paint } from '../render/canvas';
import { imageRun, trace } from './preview';
import { selectedNode, useEditor } from './store';

/** A native modal dialog that is open while `open` is true. A click on the backdrop closes it. */
export function Modal({ id, open, onClose, children }: { id: string; open: boolean; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  // Open and close with React's update, not a moment later, so the page never disagrees with the state.
  useLayoutEffect(() => {
    const d = ref.current!;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  const outside = (e: React.MouseEvent<HTMLDialogElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    if (e.target === e.currentTarget && (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)) onClose();
  };
  // The browser fires close a moment after the dialog closes. If it was opened again in between
  // (Ctrl K right after running a command), that late event must not close it again.
  const closed = () => { if (!ref.current?.open) onClose(); };
  return <dialog id={id} ref={ref} onClose={closed} onClick={outside}>{open && children}</dialog>;
}

/** A curl command that runs this workflow on the server with any files. */
function command(): { desc: string; code: string } {
  const g = useEditor.getState().graph;
  const curl = location.protocol === 'https:' ? 'curl -u forkframe -f' : 'curl -f';
  const quoted = "'graph=" + JSON.stringify(g).replaceAll("'", "'\\''") + "'";
  const files = g.nodes.filter((n) => n.type === 'src')
    .map((n) => (n.id ? "-F 'files:" + n.id + "=@more.pdf'" : '-F files=@photo.jpg -F files=@clip.mp4'));
  return {
    desc: 'Runs this workflow on the server with Bash or Git Bash. Repeat -F files=@… for every file; '
      + 'nodes skip files they cannot take. Add ?single=1 to get one result file without a ZIP.',
    code: curl + ' ' + location.origin + '/api/v2/run --form-string ' + quoted + ' ' + files.join(' ') + ' -o result.zip',
  };
}

export function ApiDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [copied, setCopied] = useState('Copy');
  const area = useRef<HTMLTextAreaElement>(null);
  const { desc, code } = open ? command() : { desc: '', code: '' };
  useEffect(() => setCopied('Copy'), [open]);
  return (
    <Modal id="pop" open={open} onClose={onClose}>
      <h2 id="title">Run via API</h2>
      <p id="desc">{desc}</p>
      <textarea id="code" ref={area} rows={7} readOnly value={code} />
      <div className="row">
        <span className="spacer" />
        <button id="copy" className="primary" onClick={async () => {
          try { await navigator.clipboard.writeText(code); setCopied('Copied'); } catch { area.current!.select(); setCopied('Press Ctrl+C'); }
        }}>{copied}</button>
        <button onClick={onClose}>Close</button>
      </div>
    </Modal>
  );
}

/** Original and processed image side by side at up to 2048 px. */
export function CompareDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const before = useRef<HTMLCanvasElement>(null);
  const after = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    if (!open) return;
    const n = selectedNode(), t = trace(n);
    if (t.kind !== 'image' || !before.current || !after.current) return;
    paint(before.current, draw(t.base, { w: 2048, h: 2048, fit: 'contain' }, 2048).c);
    paint(after.current, execute(t.base, imageRun(t.steps), n.type === 'out' ? n.fmt : null, 2048));
  }, [open]);
  return (
    <Modal id="comparison" open={open} onClose={onClose}>
      <div className="row" style={{ marginTop: 0 }}><h2>Compare</h2><span className="spacer" /><button onClick={onClose}>Close <kbd>Esc</kbd></button></div>
      <section>
        <figure><figcaption>Original</figcaption><canvas id="before" ref={before} /></figure>
        <figure><figcaption>Processed · preview</figcaption><canvas id="after" ref={after} /></figure>
      </section>
    </Modal>
  );
}

const mod = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl+';
const menuItems: [string, string, string][] = [
  ['copy', 'Copy', mod + 'C'], ['paste', 'Paste', mod + 'V'], ['group', 'Group / Ungroup', mod + 'G'], ['auto', 'Arrange', 'A'],
  ['fit', 'Fit view', 'F'], ['compare', 'Compare', 'B'], ['delete', 'Remove', 'Del'],
];

export function ContextMenu({ at, onAction, onClose }: { at: { x: number; y: number } | null; onAction: (action: string) => void; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: 0, top: 0 });
  useEffect(() => {
    if (!at || !ref.current) return;
    const m = ref.current;
    setPos({ left: Math.max(0, Math.min(innerWidth - m.offsetWidth, at.x)), top: Math.max(0, Math.min(innerHeight - m.offsetHeight, at.y)) });
    const away = (e: PointerEvent) => { if (!(e.target as HTMLElement).closest('#menu')) onClose(); };
    document.addEventListener('pointerdown', away);
    return () => document.removeEventListener('pointerdown', away);
  }, [at, onClose]);
  return (
    <div id="menu" ref={ref} role="menu" hidden={!at} style={pos}>
      {menuItems.map(([action, text, key]) => (
        <button key={action} data-action={action} role="menuitem" className={action === 'delete' ? 'danger' : ''} onClick={() => { onClose(); onAction(action); }}>
          {text}<kbd>{key}</kbd>
        </button>
      ))}
    </div>
  );
}
