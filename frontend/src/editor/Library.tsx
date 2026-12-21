import { useState, type Ref } from 'react';
import { aliases, kinds, library, libraryName, takes } from '../graph/catalog';
import type { NodeType } from '../graph/types';
import { runsInBrowser } from '../local/support';
import { SITE } from '../shared/site';
import { Icon } from '../shared/ui';
import { add, requestFit, useEditor } from './store';

/** The node library: search, click to add after the selection, or drag onto a card. */
export function Library({ search }: { search: Ref<HTMLInputElement> }) {
  const [query, setQuery] = useState('');
  const q = query.trim().toLowerCase();
  const groups = library.map(({ group, types }) => ({
    group,
    types: types.filter((t) => (kinds[t].name + ' ' + (aliases[t] ?? '') + ' ' + group).toLowerCase().includes(q)),
  })).filter((g) => g.types.length);

  const choose = (t: NodeType) => {
    add(t);
    if (innerWidth <= 840) {
      useEditor.setState({ libraryOpen: false });
      requestFit();
    }
  };

  return (
    <section id="library">
      <h2>Nodes <kbd title="Press / to search">/</kbd></h2>
      <input
        ref={search}
        type="search"
        id="search"
        aria-label="Search nodes"
        placeholder="Search nodes…"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && groups[0]) choose(groups[0].types[0]);
          if (e.key === 'Escape') { setQuery(''); e.currentTarget.blur(); }
        }}
      />
      <div id="catalog">
        {groups.map(({ group, types }) => (
          <div key={group}>
            <div className="label">{group}</div>
            {types.map((t) => (
              <button
                key={t}
                className="entry"
                data-type={t}
                draggable
                title={(t === 'src' ? 'Any files' : 'Takes ' + takes(t)) + ' · click to add or drag onto a card'}
                style={{ '--c': kinds[t].color } as React.CSSProperties}
                onClick={() => choose(t)}
                onDragStart={(e) => {
                  useEditor.setState({ dragging: t });
                  e.dataTransfer.effectAllowed = 'copy';
                  e.dataTransfer.setData('text/plain', kinds[t].name);
                }}
                onDragEnd={() => useEditor.setState({ dragging: null, dropTarget: null })}
              >
                <i><Icon type={t} /></i>{libraryName(t)}
                {SITE && !runsInBrowser({ type: t, fmt: 'png' }) && <em className="where" title="Runs in Forkframe Cloud · free account, 20 minutes a month">Cloud</em>}
              </button>
            ))}
          </div>
        ))}
        {!groups.length && <div id="noMatch">No matching nodes</div>}
      </div>
    </section>
  );
}
