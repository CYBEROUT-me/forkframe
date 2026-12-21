/** The operations for the dropped files: grouped cards to choose from, and the chosen action's settings with a Run button. */
import { REPORT_URL, openReport } from '../shared/report';
import { useState } from 'react';
import { ServerOnly } from '../shared/ServerOnly';
import { Icon } from '../shared/ui';
import { grouped, type Action, type ActionGroup, type Field, type Values } from './actions';
import { ASPECTS, largest } from '../render/crop';
import { adjusted, noAdjust, wholeImage, type Adjust } from './live';

const tones: Record<ActionGroup, string> = {
  Convert: '#8a72c9', Edit: '#3f86c7', Extract: '#b9852b', Privacy: '#5f8f3c', PDF: '#c9533a', Organize: '#2f9c8a',
};
const purposes: Record<ActionGroup, string> = {
  Convert: 'Change the format', Edit: 'Change the content', Extract: 'Pull something out', Privacy: 'Before you share', PDF: 'Work with pages', Organize: 'Names and archives',
};

export const modKey = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl';

export function Chooser({ list, marked, chosen, onChoose }: { list: Action[]; marked?: Set<string>; chosen?: string; onChoose: (a: Action) => void }) {
  const [query, setQuery] = useState('');
  const q = query.trim().toLowerCase();
  const shown = q ? list.filter((a) => [a.title, a.hint, a.group, purposes[a.group]].join(' ').toLowerCase().includes(q)) : list;
  return (
    <div id="actions" role="group" aria-label="Actions">
      {list.length > 6 && (
        <input type="search" id="actionFind" aria-label="Find an action" placeholder={'Find among ' + list.length + ' actions…'} value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && shown[0]) onChoose(shown[0]);
            if (e.key === 'Escape') setQuery('');
          }} />
      )}
      {!shown.length && <small className="cut">No action matches “{query}”. <button className="link" onClick={() => setQuery('')}>Show all</button></small>}
      {grouped(shown).map(([group, items]) => (
        <section key={group} className="actionGroup" style={{ '--tone': tones[group] } as React.CSSProperties}>
          <h3>{group}<small>{purposes[group]}</small></h3>
          <div className="actionCards">
            {items.map((a) => (
              <button key={a.id} className="action" data-action={a.id} aria-pressed={chosen === a.id} onClick={() => onChoose(a)}>
                <Icon path={a.icon} />
                <span><b>{a.title}{marked?.has(a.id) && <em className="where" title="Runs in Forkframe Cloud · free account, 20 minutes a month">Cloud</em>}</b><small>{a.hint}</small></span>
              </button>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}

function FieldInput({ field, value, onChange }: { field: Field; value: string | number; onChange: (v: string | number) => void }) {
  const id = 'q-' + field.key;
  if (field.kind === 'select') {
    return <label>{field.label}<select id={id} value={value} onChange={(e) => onChange(e.target.value)}>
      {field.options!.map(([v, t]) => <option key={v} value={v}>{t}</option>)}
    </select></label>;
  }
  if (field.kind === 'range') {
    return <label>{field.label} <b>{value}</b><input id={id} type="range" min={field.min} max={field.max} value={value} onChange={(e) => onChange(+e.target.value)} /></label>;
  }
  return <label>{field.label}<input id={id} type={field.kind === 'text' ? 'text' : 'number'} min={field.min} max={field.max} step={field.step}
    maxLength={60} value={value} onChange={(e) => onChange(field.kind === 'text' ? e.target.value : +e.target.value)} /></label>;
}

/** Turn, mirror and tune light and color by hand, before the action; shown for images. */
interface AdjustProps {
  adjust: Adjust;
  onAdjust: (a: Adjust) => void;
  /** The shown image's size, for crop aspect presets; unknown until it is drawn. */
  size?: { width: number; height: number };
  cropping: boolean;
  onCropping: (on: boolean) => void;
}

function Adjustments({ adjust, onAdjust, size, cropping, onCropping }: AdjustProps) {
  const set = (part: Partial<Adjust>) => onAdjust({ ...adjust, ...part });
  // Open by itself when something is already set; then as the user leaves it.
  const [open, setOpen] = useState(() => adjusted(adjust) || cropping);
  const aspect = (ratio: string | null) => {
    onCropping(true);
    set({ ratio, crop: ratio && size ? largest(ratio, size.width, size.height) : adjust.crop ?? { left: 0, top: 0, w: 100, h: 100 } });
  };
  const slider = (key: 'bright' | 'contrast' | 'sat', label: string) => (
    <label className="tune">
      <span>{label}<b>{adjust[key] === 100 ? '' : (adjust[key] > 100 ? '+' : '') + (adjust[key] - 100)}</b></span>
      <input type="range" id={'adj-' + key} min={40} max={160} value={adjust[key]} onChange={(e) => set({ [key]: +e.target.value })}
        onDoubleClick={() => set({ [key]: 100 })} />
    </label>
  );
  return (
    <details className="adjust" open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>Adjust by hand{adjusted(adjust) && <span className="badge">changed</span>}</summary>
      <div className="row tools">
        <button className="tool" id="adjLeft" title="Turn left" aria-label="Turn left" onClick={() => set({ turn: (adjust.turn + 3) % 4 })}>
          <Icon path="M4 8V3 M4 8H9 M4.5 8A8 8 0 1 1 4 13" /></button>
        <button className="tool" id="adjRight" title="Turn right" aria-label="Turn right" onClick={() => set({ turn: (adjust.turn + 1) % 4 })}>
          <Icon path="M20 8V3 M20 8H15 M19.5 8A8 8 0 1 0 20 13" /></button>
        <button className="tool" id="adjFlip" title="Mirror" aria-label="Mirror" aria-pressed={adjust.flip} onClick={() => set({ flip: !adjust.flip })}>
          <Icon path="M12 3V21 M9 6L3 18H9Z M15 6L21 18H15Z" /></button>
        <span className="space" />
        {adjusted(adjust) && <button className="link" id="adjReset" onClick={() => { onCropping(false); onAdjust(noAdjust); }}>Reset</button>}
      </div>
      <div className="cropRow" role="group" aria-label="Crop">
        <span>Crop</span>
        <button className={'chip'} id="cropFree" aria-pressed={cropping && !adjust.ratio} disabled={!size} onClick={() => aspect(null)}>Free</button>
        {ASPECTS.map((r) => (
          <button key={r} className="chip" data-ratio={r} aria-pressed={adjust.ratio === r && !wholeImage(adjust.crop)} disabled={!size} onClick={() => aspect(r)}>{r}</button>
        ))}
        {cropping && <button className="chip done" id="cropDone" onClick={() => onCropping(false)}>Done</button>}
        {!cropping && !wholeImage(adjust.crop) && <button className="link" id="cropOff" onClick={() => set({ crop: null, ratio: null })}>No crop</button>}
      </div>
      <div className="tunes">
        {slider('bright', 'Light')}
        {slider('contrast', 'Contrast')}
        {slider('sat', 'Color')}
      </div>
      <small>Applied to every image before the action. The crop is in proportions, so it fits images of any size. Double-click a slider to reset it.</small>
    </details>
  );
}

interface PanelProps {
  action: Action;
  /** The action needs server tools, so on the site it runs in Forkframe Cloud. */
  server?: boolean;
  values: Values;
  onValues: (v: Values) => void;
  busy: boolean;
  /** 0 to 100 while a percentage is known, null while only waiting. */
  progress: number | null;
  status: string;
  done: boolean;
  resultLink?: { url: string; name: string };
  onRun: () => void;
  onEdit: () => void;
  /** Hand adjustments, for images only. */
  adjust?: Adjust;
  onAdjust?: (a: Adjust) => void;
  /** Run on the shown file only and show the result without downloading; for actions with no live preview. */
  onTry?: () => void;
  tryName?: string;
  /** How many files Run works on. */
  count: number;
  imageSize?: { width: number; height: number };
  cropping?: boolean;
  onCropping?: (on: boolean) => void;
  /** The status is this run's error: offer to report it (the site only). */
  failed?: boolean;
}

export function Panel({ action, server, values, onValues, busy, progress, status, done, resultLink, onRun, onEdit, adjust, onAdjust, onTry, tryName, count, imageSize, cropping, onCropping, failed }: PanelProps) {
  return (
    <div id="fields" key={action.id} className="appear" style={{ '--tone': tones[action.group] } as React.CSSProperties}>
      <div className="panelHead">
        <Icon path={action.icon} />
        <div><b>{action.title}</b><small>{action.hint}</small></div>
      </div>
      {action.fields.length > 0 && (
        <div className="grid">
          {action.fields.map((f) => <FieldInput key={f.key} field={f} value={values[f.key]} onChange={(v) => onValues({ ...values, [f.key]: v })} />)}
        </div>
      )}
      {adjust && onAdjust && <Adjustments adjust={adjust} onAdjust={onAdjust} size={imageSize} cropping={!!cropping} onCropping={onCropping ?? (() => undefined)} />}
      {server && <ServerOnly />}
      <div className="runRow">
        <button className={'btn primary run' + (busy ? ' busy' : '')} id="quickRun" onClick={onRun}>
          {busy ? 'Stop' : <>{count > 1 ? 'Run on ' + count + ' files' : 'Run'}<kbd>{modKey} ↵</kbd></>}
        </button>
        {onTry && <button className="btn" id="quickTry" disabled={busy} onClick={onTry} title={'Run on ' + (tryName ?? 'this file') + ' only and show the result here'}>Try on this file</button>}
      </div>
      {busy && <div id="quickProgress" role="progressbar" aria-label="Progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress ?? undefined}
        className={progress === null ? 'wait' : ''}><i style={progress === null ? undefined : { width: progress + '%' }} /></div>}
      <div id="quickStatus" role="status" className={done ? 'done' : ''}>
        {done && <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5L10 17.5L19 7" /></svg>}
        <span>{status}{resultLink && <> · <a id="quickResult" href={resultLink.url} download={resultLink.name}>Download again</a></>}
          {failed && <> · <a id="quickReport" href={REPORT_URL} onClick={(e) => openReport(e, action.title + ': ' + status)}>Report this</a></>}</span>
      </div>
      <button className="link" id="quickEdit" disabled={busy} onClick={onEdit}>Open as a workflow in the editor ↗</button>
    </div>
  );
}
