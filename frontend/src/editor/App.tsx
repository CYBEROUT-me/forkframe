import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ReactFlowProvider, useReactFlow } from '@xyflow/react';
import { arrange, path, rootOf } from '../graph/model';
import { hasWorkspace } from '../shared/api';
import { REPORT_URL, openReport } from '../shared/report';
import { PATHS, SITE, cloudUrl } from '../shared/site';
import { TopBar } from '../shared/TopBar';
import { Icon } from '../shared/ui';
import type { NodeType } from '../graph/types';
import { Canvas, FIT, type MenuRequest } from './Canvas';
import { CommandPalette, ShortcutsDialog, TemplateGallery, catalogCommands, mod, type Command } from './Commands';
import { ApiDialog, CompareDialog, ContextMenu } from './Dialogs';
import { Guide } from './Guide';
import { ui } from './icons';
import { Inspector } from './Inspector';
import { Library } from './Library';
import { ResultsTray } from './Results';
import { comparable } from './preview';
import { openProject, projectChanged, saveOrCreate, syncText } from './project';
import { deliver, exportProject, stopExport } from './run';
import {
  add, applyPreset, canExport, chosen, copySelection, deletePicked, edit, followTheme, itemFor, openTemplate, openWorkflow, outputs,
  pasteSelection, receive, redo, rename, requestFit, selectedNode, serialize, setPicked, showGuide, start, toggleGroup, undo, useEditor, where,
} from './store';

export function App() {
  const [failed, setFailed] = useState<string | null>(null);
  const [ready, setReady] = useState(!useEditor.getState().projectId);
  useEffect(() => {
    followTheme();
    if (!useEditor.getState().projectId) { start(); return; }
    void openProject().then((error) => { if (error) setFailed(error); else setReady(true); });
  }, []);
  if (failed) {
    return <div className="unavailable"><p>{failed}</p><a href={cloudUrl('/dashboard')}>Return to dashboard</a></div>;
  }
  return <ReactFlowProvider><Editor ready={ready} /></ReactFlowProvider>;
}

/** A small menu under a toolbar button; closes on a choice, Escape or a click elsewhere. */
function Menu({ id, label, icon, children }: { id: string; label: string; icon: string; children: (close: () => void) => React.ReactNode }) {
  const [open, setOpen] = useState(false);
  const holder = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => { if (!holder.current?.contains(e.target as Node)) setOpen(false); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { setOpen(false); holder.current?.querySelector('button')?.focus(); } };
    document.addEventListener('pointerdown', away);
    document.addEventListener('keydown', key);
    return () => { document.removeEventListener('pointerdown', away); document.removeEventListener('keydown', key); };
  }, [open]);
  return (
    <div className="menuWrap" ref={holder}>
      <button id={id} className="ghost" aria-label={label} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon path={icon} /><span className="label-text">{label}</span><Icon path={ui.chevron} />
      </button>
      {open && <div className="popover" role="menu">{children(() => setOpen(false))}</div>}
    </div>
  );
}

const NARROW = 'forkframe.narrowHint';

/** On a phone: a note, until dismissed, that the editor is made for larger screens. */
function NarrowHint() {
  const [shown, setShown] = useState(() => {
    try { return matchMedia('(max-width: 699px)').matches && !localStorage.getItem(NARROW); } catch { return false; }
  });
  if (!shown) return null;
  const dismiss = () => { setShown(false); try { localStorage.setItem(NARROW, '1'); } catch { /* this page only */ } };
  return (
    <div id="narrowHint" role="note">
      <span>The editor works best on a larger screen. <a href={PATHS.home}>Quick actions</a> suit phones.</span>
      <button className="icon" aria-label="Dismiss" onClick={dismiss}><Icon path={ui.close} /></button>
    </div>
  );
}

function Editor({ ready }: { ready: boolean }) {
  const s = useEditor();
  const rf = useReactFlow();
  const [menu, setMenu] = useState<MenuRequest | null>(null);
  const [dialog, setDialog] = useState<'' | 'api' | 'compare' | 'gallery' | 'commands' | 'keys'>('');
  const [over, setOver] = useState(false);
  const search = useRef<HTMLInputElement>(null);
  const filesInput = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);
  const jsonInput = useRef<HTMLInputElement>(null);
  const moreInput = useRef<HTMLInputElement>(null);
  const sourceTarget = useRef(0);
  const g = s.graph;
  const busy = s.locked || s.tracking;
  const workspace = hasWorkspace();
  const close = useCallback(() => setDialog(''), []);

  const chooseFiles = useCallback((sourceId: number) => {
    sourceTarget.current = sourceId;
    moreInput.current!.click();
  }, []);

  /** Add files: to the source of the selected card. */
  const browse = () => {
    const root = rootOf(selectedNode(), g);
    if (root.id) chooseFiles(root.id);
    else filesInput.current!.click();
  };

  const openCompare = () => { if (comparable(selectedNode())) setDialog('compare'); };
  const fit = () => void rf.fitView(FIT);
  const saveJson = () => deliver(new Blob([serialize()], { type: 'application/json' }), 'workflow.json');
  const toggleLibrary = () => useEditor.setState({ libraryOpen: !useEditor.getState().libraryOpen });
  const pickTemplate = (id: string) => { close(); openTemplate(id); };

  const action = (name: string) => {
    if (name === 'copy') copySelection();
    else if (name === 'paste') pasteSelection();
    else if (name === 'delete') deletePicked();
    else if (name === 'group') toggleGroup();
    else if (name === 'auto') edit((d) => arrange(d), true);
    else if (name === 'fit') fit();
    else if (name === 'compare') openCompare();
  };

  /** Everything the command palette offers besides nodes and templates. */
  const commands = useMemo<Command[]>(() => {
    const own: Omit<Command, 'section'>[] = [
      { id: 'export', title: 'Export', note: mod + ' Enter', icon: ui.export, words: 'run download process', run: () => { if (canExport()) void exportProject(); } },
      { id: 'files', title: 'Add files…', icon: ui.plus, words: 'choose open upload browse', run: () => filesInput.current!.click() },
      { id: 'folder', title: 'Add a folder…', icon: ui.folder, words: 'directory upload', run: () => folderInput.current!.click() },
      { id: 'fit', title: 'Fit view', note: 'F', icon: ui.fit, words: 'zoom center', run: fit },
      { id: 'arrange', title: 'Arrange cards', note: 'A', icon: ui.arrange, words: 'layout tidy auto', run: () => edit((d) => arrange(d), true) },
      { id: 'undo', title: 'Undo', note: mod + ' Z', icon: ui.undo, run: undo },
      { id: 'redo', title: 'Redo', note: mod + ' Shift Z', icon: ui.redo, run: redo },
      { id: 'save', title: 'Save JSON', icon: ui.save, words: 'download workflow file export json', run: saveJson },
      { id: 'open', title: 'Open a workflow file…', icon: ui.open, words: 'json load import', run: () => jsonInput.current!.click() },
      { id: 'templates', title: 'Browse templates…', icon: ui.templates, words: 'gallery presets start', run: () => setDialog('gallery') },
      { id: 'library', title: 'Show or hide the node library', icon: ui.sidebar, words: 'sidebar panel toggle', run: toggleLibrary },
      { id: 'map', title: 'Show or hide the overview map', icon: ui.map, words: 'minimap', run: () => useEditor.setState({ minimap: !useEditor.getState().minimap }) },
      { id: 'guide', title: 'Open the guide', icon: ui.help, words: 'help tour steps', run: () => showGuide(0) },
      { id: 'api', title: 'Run via API…', icon: ui.code, words: 'curl command script', run: () => { if (outputs().length) setDialog('api'); } },
      { id: 'keys', title: 'Keyboard shortcuts', note: '?', icon: ui.keys, words: 'keys help', run: () => setDialog('keys') },
      ...(SITE ? [{ id: 'feedback', title: 'Send feedback or report a problem', icon: ui.help, words: 'bug idea suggest contact support mac',
        run: () => void window.open('/feedback', '_blank') }] : []),
    ];
    // The handlers read the store when they run, so the list is made once.
    return [...own.map((c) => ({ ...c, section: 'Commands' as const })), ...catalogCommands((t: NodeType) => add(t), openTemplate)];
  }, []);

  // Keyboard shortcuts on the canvas. A layout effect, so the listener is replaced as soon as React
  // updates the page: a key pressed right after (Ctrl K just after running a command) sees the new state.
  useLayoutEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = useEditor.getState();
      const k = e.key.toLowerCase(), mod = e.ctrlKey || e.metaKey;
      if (mod && k === 'k' && !t.locked && !t.tracking) {
        e.preventDefault();
        setMenu(null);
        setDialog((d) => (d === 'commands' ? '' : 'commands'));
        return;
      }
      if (dialog || t.locked || t.tracking || (e.target as HTMLElement).matches('input,textarea,select')) return;
      if (mod && k === 'enter') { e.preventDefault(); if (canExport()) void exportProject(); return; }
      if (k === '?') { e.preventDefault(); setDialog('keys'); return; }
      if (k === '/') {
        e.preventDefault();
        useEditor.setState({ libraryOpen: true });
        setTimeout(() => search.current?.select());
      }
      if (k === 'escape') { setMenu(null); setPicked([]); }
      if (k === 'delete') deletePicked();
      if (mod && ['a', 'c', 'v', 'g'].includes(k)) {
        e.preventDefault();
        if (k === 'a') setPicked(t.graph.nodes.map((n) => n.id));
        if (k === 'c') copySelection();
        if (k === 'v') pasteSelection();
        if (k === 'g' && (chosen().length > 1 || chosen().some((n) => n.group))) toggleGroup();
        return;
      }
      if (!mod && !e.altKey && ['a', 'b', 'f'].includes(k)) action(({ a: 'auto', b: 'compare', f: 'fit' } as const)[k as 'a']);
      if (mod && ['d', 'z', 'y'].includes(k)) {
        e.preventDefault();
        if (k === 'd') { const n = selectedNode(); if (n.id && n.type !== 'src' && n.type !== 'gate') add(n.type, true); }
        else if (k === 'y' || e.shiftKey) redo();
        else undo();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  });

  // Drop files anywhere on the page.
  useEffect(() => {
    const over = (e: DragEvent) => {
      if (useEditor.getState().dragging) return;
      e.preventDefault();
      if (e.dataTransfer?.types.includes('Files')) setOver(true);
    };
    const leave = (e: DragEvent) => { if (!e.relatedTarget) setOver(false); };
    const drop = (e: DragEvent) => {
      if (useEditor.getState().dragging) { useEditor.setState({ dragging: null, dropTarget: null }); return; }
      e.preventDefault();
      setOver(false);
      if (e.dataTransfer?.files.length) void receive(e.dataTransfer.files);
    };
    document.addEventListener('dragover', over);
    document.addEventListener('dragleave', leave);
    document.addEventListener('drop', drop);
    return () => {
      document.removeEventListener('dragover', over);
      document.removeEventListener('dragleave', leave);
      document.removeEventListener('drop', drop);
    };
  }, []);

  // Projects: warn before leaving with unsaved changes; reload when restored from the back/forward cache.
  useEffect(() => {
    const before = (e: BeforeUnloadEvent) => {
      const t = useEditor.getState();
      if (t.projectId && t.version && (projectChanged() || t.tracking)) e.preventDefault();
    };
    const show = (e: PageTransitionEvent) => { if (e.persisted && useEditor.getState().projectId) location.reload(); };
    window.addEventListener('beforeunload', before);
    window.addEventListener('pageshow', show);
    return () => { window.removeEventListener('beforeunload', before); window.removeEventListener('pageshow', show); };
  }, []);

  useEffect(() => { document.title = g.name + ' · Forkframe'; }, [g.name]);
  useEffect(() => { requestFit(); }, [s.libraryOpen, s.guideVisible]);

  const outs = outputs().length;
  const first = itemFor(g.nodes[0]);
  /** A failed export, while the status bar still shows it. */
  const failure = s.failure && s.failure === s.status && !s.locked ? s.failure : '';
  const pick = (handle: (files: File[]) => void) => (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = [...(e.target.files ?? [])];
    e.target.value = '';
    if (files.length) handle(files);
  };

  return (
    <div className={'app' + (over ? ' over' : '')} inert={!ready} data-busy={busy || undefined}>
      <TopBar current="editor" loading={!ready || s.locked} />
      <NarrowHint />
      <header className="toolbar" inert={busy}>
        <button id="toggle" className="icon" aria-label="Toggle node library" aria-pressed={s.libraryOpen} title="Node library" onClick={toggleLibrary}>
          <Icon path={ui.sidebar} />
        </button>
        <input id="sourceName" aria-label="Workflow name" maxLength={45} key={g.name} defaultValue={g.name} title="Rename the workflow"
          onBlur={(e) => { if (e.target.value !== g.name) rename(e.target.value); }}
          onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }} />
        {workspace && <small id="sync">{syncText()}</small>}
        <span className="sep" />
        <button id="browse" className="ghost" title="Add files to the selected source" onClick={browse}><Icon path={ui.plus} />Add files</button>
        <button id="folder" className="icon" aria-label="Add a folder" title="Add a folder" onClick={() => folderInput.current!.click()}><Icon path={ui.folder} /></button>
        <Menu id="fileMenu" label="Workflow" icon={ui.file}>
          {(done) => <>
            <button id="templates" className="menuItem" role="menuitem" onClick={() => { done(); setDialog('gallery'); }}><Icon path={ui.templates} />Templates…</button>
            <div className="menuRule" />
            <button id="open" className="menuItem" role="menuitem" onClick={() => { done(); jsonInput.current!.click(); }}><Icon path={ui.open} />Open workflow…</button>
            <button id="save" className="menuItem" role="menuitem" onClick={() => { done(); saveJson(); }}><Icon path={ui.save} />Save JSON</button>
          </>}
        </Menu>
        <span className="sep" />
        <button id="undo" className="icon" aria-label="Undo" title={'Undo · ' + mod + ' Z'} disabled={!s.history.length} onClick={undo}><Icon path={ui.undo} /></button>
        <button id="redo" className="icon" aria-label="Redo" title={'Redo · ' + mod + ' Shift Z'} disabled={!s.future.length} onClick={redo}><Icon path={ui.redo} /></button>
        <span className="spacer" />
        <button id="palette" className="ghost" title="Search commands, nodes and templates" onClick={() => setDialog('commands')}>
          <span className="text">Search or run a command</span><kbd>{mod} K</kbd>
        </button>
        <button id="help" className="icon" aria-label="Guide" title="Guide" onClick={() => showGuide(0)}><Icon path={ui.help} /></button>
        <button id="api" className="ghost" disabled={!outs} title="Run this workflow from a script" onClick={() => setDialog('api')}><Icon path={ui.code} /><span className="label-text">API</span></button>
        {workspace && (
          <button id="projectSave" className="ghost" disabled={s.saving || (!!s.projectId && !projectChanged())} onClick={() => void saveOrCreate()}>Save project</button>
        )}
        {s.locked
          ? <button className="primary" id="run" onClick={stopExport}><Icon path={ui.stop} />Stop</button>
          : <button className="primary" id="run" title={'Export · ' + mod + ' Enter'} disabled={!canExport() || s.tracking} onClick={() => void exportProject()}>
            <Icon path={ui.export} />Export
          </button>}
      </header>
      <select id="preset" className="compat" tabIndex={-1} aria-hidden="true" value="" onChange={(e) => { if (e.target.value) applyPreset(e.target.value); }}>
        <option value="">Templates</option>
        <option>Web essentials</option>
        <option>Social pack</option>
        <option>Monochrome</option>
      </select>
      <main className={s.libraryOpen ? '' : 'no-library'} inert={busy}>
        <Library search={search} />
        <article>
          <Guide onPick={() => filesInput.current!.click()} />
          <Canvas onMenu={setMenu} />
          <ResultsTray />
        </article>
        <Inspector onCompare={openCompare} onChooseFiles={chooseFiles} />
      </main>
      <footer>
        <span id="status" role="status">{s.status}</span>
        {SITE && failure && <a id="report" href={REPORT_URL} onClick={(e) => openReport(e, failure)}>Report this</a>}
        <span className="spacer" />
        {SITE && <a id="feedbackLink" href="/feedback" target="_blank" rel="noopener">Feedback</a>}
        <button className="ghost" id="keysHint" style={{ padding: '0 6px', font: 'inherit' }} onClick={() => setDialog('keys')}>Shortcuts <kbd>?</kbd></button>
        <span id="local">{(first?.file ? '' : 'Sample · ') + 'Processed ' + where()}</span>
      </footer>
      <input id="files" ref={filesInput} type="file" multiple hidden onChange={pick((f) => void receive(f))} />
      <input id="directory" ref={folderInput} type="file" multiple hidden {...{ webkitdirectory: '' }} onChange={pick((f) => void receive(f))} />
      <input id="json" ref={jsonInput} type="file" accept=".json" hidden onChange={pick((f) => void f[0].text().then(openWorkflow))} />
      <input id="moreInput" ref={moreInput} type="file" multiple hidden onChange={pick((f) => void receive(f, sourceTarget.current))} />
      <ApiDialog open={dialog === 'api'} onClose={close} />
      <CompareDialog open={dialog === 'compare'} onClose={close} />
      <TemplateGallery open={dialog === 'gallery'} onClose={close} onPick={pickTemplate} />
      <CommandPalette open={dialog === 'commands'} onClose={close} commands={commands} />
      <ShortcutsDialog open={dialog === 'keys'} onClose={close} />
      <ContextMenu at={menu} onAction={action} onClose={() => setMenu(null)} />
    </div>
  );
}

/** Read-only access for browser tests and debugging in the console. */
export function exposeForTests() {
  const get = useEditor.getState;
  Object.assign(window, {
    forkframe: {
      get state() { return get(); },
      graph: () => get().graph,
      node: (id: number) => get().graph.nodes.find((n) => n.id === id),
      selected: () => selectedNode(),
      /** Steps from the source to every output, without positions. */
      recipe: () => outputs().map((o) => path(o, get().graph).map(({ id: _i, parent: _p, x: _x, y: _y, group: _g, ...rest }) => rest)),
      /** The current file of the first source: name, type and image size. */
      source: () => {
        const item = get().items[''];
        return { name: item?.name, media: item?.media, width: item?.img?.width ?? 0, height: item?.img?.height ?? 0 };
      },
    },
  });
}
