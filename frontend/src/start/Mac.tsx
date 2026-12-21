/**
 * "Forkframe for Mac" on the site's home page: a native app that is planned, not promised.
 * Interest decides it, so the one button opens the feedback form on the Mac topic.
 */
import { Icon } from '../shared/ui';

const points: [string, string, string][] = [
  ['M4 7.5A1.5 1.5 0 0 1 5.5 6H10l2 2.5h6.5A1.5 1.5 0 0 1 20 10v8.5a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 18.5Z M12 11.5v5 M9.5 14l2.5 2.5L14.5 14',
    'Drag from Finder', 'Drop files and whole folders straight from Finder or the Dock.'],
  ['M2 9a15 15 0 0 1 20 0 M5.5 12.5a10 10 0 0 1 13 0 M9 16a5 5 0 0 1 6 0 M12 19.5h.01 M3 3l18 18',
    'Works offline', 'No connection needed: on a train, or behind a strict company network.'],
  ['M5 4h14v11H5Z M2 18h20 M9 8l-2 2 2 2 M15 8l2 2-2 2',
    'Heavy steps on your Mac', 'Video, reading scans and office files run on your own machine, without Cloud.'],
];

export function MacTeaser() {
  return (
    <section id="mac" aria-labelledby="macTitle">
      <div className="macText">
        <p className="macEyebrow"><span aria-hidden="true" />Maybe next · Forkframe for Mac</p>
        <h2 id="macTitle">A Mac app, <em>if you want one.</em></h2>
        <p className="macLead">We are thinking about a native Forkframe for Mac. It is planned, not promised: we will build it if enough people tell us they would use it.</p>
        <ul className="macPoints">
          {points.map(([path, title, text]) => <li key={title}><Icon path={path} /><span><b>{title}</b><small>{text}</small></span></li>)}
        </ul>
        <div className="row">
          <a className="btn primary" id="macVote" href="/feedback?topic=mac">I’d use it — tell us</a>
          <a className="link" href="/feedback">Other feedback</a>
        </div>
      </div>
      <MacArt />
    </section>
  );
}

/** A file dragged from a Finder window into Forkframe's window. Colors from the page's palette. */
function MacArt() {
  const file = (x: number, y: number, tone: string, key: string) => (
    <g key={key} transform={`translate(${x} ${y})`}>
      <path className="m-sheet" d="M0 2a2 2 0 0 1 2-2h13l7 7v21a2 2 0 0 1-2 2H2a2 2 0 0 1-2-2Z" />
      <path className="m-fold" d="M15 0v5a2 2 0 0 0 2 2h5" />
      <rect x="4" y="15" width="14" height="9" rx="1.5" style={{ fill: tone, opacity: 0.75 }} />
      <rect className="m-label" x="1" y="35" width="20" height="3" rx="1.5" />
    </g>
  );
  return (
    <div className="macArt" aria-hidden="true">
      <svg viewBox="4 12 392 228" role="presentation">
        {/* Finder */}
        <g className="m-window m-back">
          <rect x="14" y="62" width="184" height="152" rx="10" className="m-frame" />
          <path className="m-bar" d="M14 72a10 10 0 0 1 10-10h164a10 10 0 0 1 10 10v12H14Z" />
          <circle cx="28" cy="73" r="3.4" className="m-light" /><circle cx="39" cy="73" r="3.4" className="m-light" /><circle cx="50" cy="73" r="3.4" className="m-light" />
          <path className="m-side" d="M14 84h44v120a10 10 0 0 1-10 10H24a10 10 0 0 1-10-10Z" />
          <rect className="m-label" x="22" y="96" width="26" height="3" rx="1.5" /><rect className="m-label" x="22" y="108" width="20" height="3" rx="1.5" /><rect className="m-label" x="22" y="120" width="24" height="3" rx="1.5" />
          {file(72, 98, '#8a72c9', 'a')}{file(110, 98, '#c9533a', 'b')}{file(72, 150, '#3f86c7', 'c')}{file(110, 150, '#4f9a66', 'd')}
        </g>
        {/* Forkframe */}
        <g className="m-window m-front">
          <rect x="150" y="22" width="236" height="204" rx="12" className="m-frame" />
          <path className="m-bar" d="M150 34a12 12 0 0 1 12-12h212a12 12 0 0 1 12 12v12H150Z" />
          <circle cx="166" cy="34" r="4" fill="#ff5f57" /><circle cx="179" cy="34" r="4" fill="#febc2e" /><circle cx="192" cy="34" r="4" fill="#28c840" />
          <text x="268" y="37.5" textAnchor="middle" className="m-title">Forkframe</text>
          <rect x="164" y="58" width="208" height="98" rx="10" className="m-drop" />
          <path className="m-arrow" d="M282 80v26 M272 97l10 10 10-10 M266 116h32" />
          <text x="282" y="140" textAnchor="middle" className="m-hint">Drop to convert</text>
          <g className="m-rowItem"><rect x="164" y="170" width="16" height="16" rx="4" style={{ fill: '#8a72c9', opacity: 0.8 }} /><rect className="m-track" x="188" y="176" width="184" height="4" rx="2" /><rect className="m-done" x="188" y="176" width="184" height="4" rx="2" /></g>
          <g className="m-rowItem"><rect x="164" y="196" width="16" height="16" rx="4" style={{ fill: '#c9533a', opacity: 0.8 }} /><rect className="m-track" x="188" y="202" width="184" height="4" rx="2" /><rect className="m-progress" x="188" y="202" width="112" height="4" rx="2" /></g>
        </g>
        {/* The file on its way, and the pointer holding it */}
        <g className="m-dragged" transform="translate(188 70) rotate(-9)">
          <path className="m-sheet m-lifted" d="M0 2a2 2 0 0 1 2-2h15l8 8v24a2 2 0 0 1-2 2H2a2 2 0 0 1-2-2Z" />
          <path className="m-fold" d="M17 0v6a2 2 0 0 0 2 2h6" />
          <rect x="4" y="16" width="17" height="11" rx="1.5" style={{ fill: '#8a72c9', opacity: 0.8 }} />
          <circle cx="25" cy="2" r="8" className="m-badge" /><text x="25" y="5.2" textAnchor="middle" className="m-count">3</text>
        </g>
        <path className="m-pointer" d="M211 94l0 17 4.2-4 3 6.6 3-1.4-3-6.4 5.8-.4Z" />
      </svg>
    </div>
  );
}
