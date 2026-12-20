/** The last runs on this browser: file names, sizes, types, the action, time and result name. */
import { kb } from './format';
import type { Recent as Run } from './history';

const ago = (time: number, now = Date.now()) => {
  const s = Math.max(0, Math.round((now - time) / 1000));
  if (s < 60) return 'just now';
  if (s < 3600) return Math.floor(s / 60) + ' min ago';
  if (s < 86400) return Math.floor(s / 3600) + ' h ago';
  return new Date(time).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
};

export function RecentRuns({ runs, onClear, onReuse }: { runs: Run[]; onClear: () => void; onReuse: (run: Run) => void }) {
  if (!runs.length) return null;
  return (
    <section id="recent">
      <div className="row"><h2>Recent</h2><div className="space" />
        <button className="btn" id="recentClear" onClick={onClear}>Clear</button>
      </div>
      <small className="note">Only names, sizes and types are remembered, in this browser. The files themselves are not kept anywhere.</small>
      <ul>
        {runs.map((r) => (
          <li key={r.id} className="appear">
            <div className="row"><b>{r.action}</b><span className="when" title={new Date(r.time).toLocaleString('en-US')}>{ago(r.time)}</span>
              <div className="space" />
              {r.actionId && <button className="link reuse" onClick={() => onReuse(r)} title="The same action and settings, on files you choose">Use again</button>}
            </div>
            <div className="what">
              {r.files.map((f, i) => <span key={i} title={f.name}>{f.name} <small>{f.type} · {kb(f.size)}</small></span>)}
              {r.count > r.files.length && <small>and {r.count - r.files.length} more</small>}
            </div>
            <div className="made">→ <span title={r.result}>{r.result}</span></div>
          </li>
        ))}
      </ul>
    </section>
  );
}
