/** The template gallery, the command palette (Ctrl/Cmd+K) and the list of keyboard shortcuts (?). */
import { useEffect, useMemo, useRef, useState } from 'react';
import { aliases, kinds, library, libraryName } from '../graph/catalog';
import type { NodeType } from '../graph/types';
import { Icon } from '../shared/ui';
import { Modal } from './Dialogs';
import { gallery, stepsOf } from './templates';
import { useEditor } from './store';

export const mod = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl';

export function TemplateGallery({ open, onClose, onPick }: { open: boolean; onClose: () => void; onPick: (id: string) => void }) {
  const [query, setQuery] = useState('');
  const current = useEditor((s) => s.graph.name);
  useEffect(() => { if (open) setQuery(''); }, [open]);
  const q = query.trim().toLowerCase();
  const shown = gallery.filter((t) => (t.name + ' ' + t.hint + ' ' + t.group).toLowerCase().includes(q));
  const groups = [...new Set(shown.map((t) => t.group))];
  return (
    <Modal id="gallery" open={open} onClose={onClose}>
      <header>
        <h2>Templates</h2>
        <p className="muted">Start from a finished workflow. Undo returns to yours.</p>
        <input id="galleryFind" type="search" placeholder="Find a template…" aria-label="Find a template" value={query} autoFocus
          onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && shown[0]) onPick(shown[0].id); }} />
      </header>
      <div className="templateGroups">
        {groups.map((group) => (
          <section key={group}>
            <div className="label">{group}</div>
            <div className="templates">
              {shown.filter((t) => t.group === group).map((t) => (
                <button key={t.id} className="template" data-template={t.id} aria-current={t.name === current} onClick={() => onPick(t.id)}>
                  <b>{t.name}</b>
                  <small>{t.hint}</small>
                  <span className="steps" aria-hidden="true">
                    {stepsOf(t.build()).map((type, i) => (
                      <span key={i} style={{ display: 'contents' }}>
                        {i > 0 && <span>›</span>}
                        <i className="chip" style={{ '--c': kinds[type].color } as React.CSSProperties} title={kinds[type].name}><Icon type={type} /></i>
                      </span>
                    ))}
                  </span>
                </button>
              ))}
            </div>
          </section>
        ))}
        {!shown.length && <p>No template matches “{query}”.</p>}
      </div>
    </Modal>
  );
}

export interface Command {
  id: string;
  title: string;
  section: 'Commands' | 'Templates' | 'Add a node';
  run: () => void;
  /** Extra search words. */
  words?: string;
  /** Shortcut or note shown on the right. */
  note?: string;
  icon?: string;
  type?: NodeType;
}

/** Nodes and templates as palette entries; the editor adds its commands. */
export function catalogCommands(addNode: (t: NodeType) => void, openTemplate: (id: string) => void): Command[] {
  const nodes = library.flatMap(({ group, types }) => types.map((type): Command => ({
    id: 'node-' + type, title: libraryName(type), section: 'Add a node', note: group, type,
    words: kinds[type].name + ' ' + (aliases[type] ?? '') + ' ' + group, run: () => addNode(type),
  })));
  const templates = gallery.map((t): Command => ({
    id: 'template-' + t.id, title: t.name, section: 'Templates', note: t.group, words: t.hint, icon: 'M4 4H10V10H4Z M14 4H20V10H14Z M4 14H10V20H4Z M14 14H20V20H14Z',
    run: () => openTemplate(t.id),
  }));
  return [...nodes, ...templates];
}

const order = ['Commands', 'Add a node', 'Templates'];

/** Search and run: commands, nodes to add and templates. Arrows move, Enter runs. */
export function CommandPalette({ open, onClose, commands }: { open: boolean; onClose: () => void; commands: Command[] }) {
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const list = useRef<HTMLUListElement>(null);
  useEffect(() => { if (open) { setQuery(''); setIndex(0); } }, [open]);
  const found = useMemo(() => {
    const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const score = (c: Command) => {
      const title = c.title.toLowerCase(), all = title + ' ' + (c.words ?? '').toLowerCase() + ' ' + c.section.toLowerCase();
      if (!words.every((w) => all.includes(w))) return -1;
      return title.startsWith(words[0] ?? '') ? 0 : words.every((w) => title.includes(w)) ? 1 : 2;
    };
    return commands.map((c) => [c, score(c)] as const).filter(([, s]) => s >= 0)
      .sort((a, b) => (words.length ? a[1] - b[1] : 0) || order.indexOf(a[0].section) - order.indexOf(b[0].section))
      .map(([c]) => c);
  }, [commands, query]);
  useEffect(() => { setIndex(0); }, [query]);
  useEffect(() => { list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' }); }, [index]);
  const run = (c?: Command) => { if (!c) return; onClose(); c.run(); };
  let last = '';
  return (
    <Modal id="commands" open={open} onClose={onClose}>
      <input id="commandFind" role="combobox" aria-expanded="true" aria-controls="commandList" aria-label="Search commands, nodes and templates"
        placeholder="Search commands, nodes and templates…" autoFocus value={query} onChange={(e) => setQuery(e.target.value)}
        aria-activedescendant={found[index] ? 'cmd-' + found[index].id : undefined}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') { e.preventDefault(); setIndex((i) => Math.min(found.length - 1, i + 1)); }
          if (e.key === 'ArrowUp') { e.preventDefault(); setIndex((i) => Math.max(0, i - 1)); }
          if (e.key === 'Enter') { e.preventDefault(); run(found[index]); }
        }} />
      <ul id="commandList" role="listbox" ref={list} aria-label="Results">
        {found.map((c, i) => {
          const head = query.trim() ? '' : c.section !== last ? (last = c.section) : '';
          return (
            <li key={c.id} role="presentation">
              {head && <div className="label">{head}</div>}
              <button id={'cmd-' + c.id} className="command" role="option" aria-selected={i === index} tabIndex={-1} data-command={c.id}
                onMouseMove={() => setIndex(i)} onClick={() => run(c)}>
                <i className="chip" style={{ '--c': c.type ? kinds[c.type].color : 'var(--muted)' } as React.CSSProperties}>
                  <Icon type={c.type} path={c.type ? undefined : c.icon} />
                </i>
                {c.title}
                {c.note && <small>{c.note}</small>}
              </button>
            </li>
          );
        })}
      </ul>
      {!found.length && <div id="commandEmpty">Nothing matches “{query}”.</div>}
    </Modal>
  );
}

const shortcuts: [string, string][] = [
  [mod + ' K', 'Search commands, nodes and templates'],
  ['/', 'Search the node library'],
  ['?', 'This list'],
  [mod + ' Z · ' + mod + ' Shift Z', 'Undo · Redo'],
  [mod + ' C · ' + mod + ' V', 'Copy · Paste cards'],
  [mod + ' D', 'Duplicate the selected card'],
  [mod + ' G', 'Group or ungroup'],
  [mod + ' A', 'Select every card'],
  ['Shift click · Shift drag', 'Select more cards'],
  ['Delete', 'Remove the selection'],
  ['A', 'Arrange'],
  ['F', 'Fit view'],
  ['B', 'Compare with the original'],
  [mod + ' Enter', 'Export'],
  ['Esc', 'Close · clear the selection'],
];

export function ShortcutsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <Modal id="keys" open={open} onClose={onClose}>
      <h2>Keyboard shortcuts</h2>
      <dl>
        {shortcuts.map(([keys, what]) => (
          <div key={keys} style={{ display: 'contents' }}>
            <dt>{keys.split(' ').map((k, i) => (k === '·' ? <span key={i} className="muted"> · </span>
              : /^[a-z]{2,}$/.test(k) ? <span key={i} className="muted"> {k}</span> : <kbd key={i}>{k}</kbd>))}</dt>
            <dd>{what}</dd>
          </div>
        ))}
      </dl>
      <div className="row"><span className="spacer" /><button onClick={onClose}>Close</button></div>
    </Modal>
  );
}
