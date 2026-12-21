import { useEffect } from 'react';
import { starters, terminal } from '../graph/model';
import { Icon } from '../shared/ui';
import { ui } from './icons';
import { describe } from './preview';
import { exportProject } from './run';
import { hideGuide, outputs, select, showGuide, takeSample, useEditor, where } from './store';

const titles = ['1 / 3 · Source', '2 / 3 · Review', '3 / 3 · Export', 'Done'];

/** A three-step guide above the canvas: choose files, review, export. */
export function Guide({ onPick }: { onPick: () => void }) {
  const s = useEditor();
  const g = s.graph;
  const files = s.batches['']?.files.length ?? 0;
  const step = s.guideStep;
  useEffect(() => {
    if (step > 3) useEditor.setState({ guideStep: 0 });
  }, [step]);
  if (!s.guideVisible) return null;

  const count = outputs().length;
  const example = s.starter && g.name === starters[s.starter].name ? starters[s.starter].hint : null;
  const tips = [
    example || 'Drop any files — images, video, audio, PDF or ZIP — or use the sample image.',
    'Select a card to change its settings. Each card shows what happens to the current file.',
    !count ? 'Add an output node before exporting.'
      : 'Every file runs through the workflow ' + where() + '. Cards skip files they cannot take. '
        + (files ? 'Your originals stay unchanged.' : 'Using the sample.'),
    'Download started. The files are listed under the canvas. Choose new files to reuse these settings; Save JSON keeps your workflow.',
  ];

  return (
    <div id="guide">
      <div id="guideCopy" aria-live="polite"><b id="guideTitle">{titles[step]}</b><div id="guideText">{tips[step]}</div></div>
      {step !== 0 && step !== 3 && <button id="guideBack" onClick={() => showGuide(step - 1)}>Back</button>}
      {(step === 0 || step === 3) && <button id="guidePick" onClick={onPick}>{step === 3 ? 'Choose new files' : 'Choose files'}</button>}
      {step !== 3 && <button className="primary" id="guideNext" disabled={step === 2 && !count}
        onClick={() => (step === 2 ? void exportProject() : step === 0 && !files ? void takeSample() : showGuide(step + 1))}>
        {[files ? 'Review' : 'Use the sample', 'Continue', 'Export'][step]}
      </button>}
      <button id="guideDismiss" className="icon" aria-label="Close guide" title="Close guide" onClick={hideGuide}><Icon path={ui.close} /></button>
      {step === 1 && <div id="guideFormats">
        {g.nodes.filter(terminal).map((n) => (
          <button key={n.id} className={s.selected === n.id ? 'current' : ''} onClick={() => select(n.id)}>{describe(n)}</button>
        ))}
      </div>}
    </div>
  );
}
