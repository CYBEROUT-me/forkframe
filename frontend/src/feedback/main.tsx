/**
 * forkframe.app/feedback: a bug, an idea, a vote for the Mac app. Sent to Forkframe Cloud's
 * POST /feedback without cookies, which emails it to the team (forkframe_ee/feedback.py).
 * When that fails, the person can send the same words from their own mail app.
 */
import { StrictMode, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { createRoot } from 'react-dom/client';
import '../shared/base.css';
import './feedback.css';
import { failure } from '../shared/api';
import { takeReport } from '../shared/report';
import { LINKS, PATHS, cloudUrl } from '../shared/site';
import { TopBar } from '../shared/TopBar';
import {
  MESSAGE_MAX, SUPPORT, TOPICS, detailLines, fromReport, mailto, payload, problem, referrerPath, technicalDetails, topicFrom, type Topic,
} from './form';

type Sent = { email: string; topic: Topic };

/** The note a "Report this" link left in this tab, read once when the page opens. */
const report = takeReport();

function Form({ onSent }: { onSent: (s: Sent) => void }) {
  const [topic, setTopic] = useState<Topic>(() => (report ? 'bug' : topicFrom(location.search)));
  const [message, setMessage] = useState(() => (report ? fromReport(report.error) : ''));
  const [email, setEmail] = useState('');
  const [website, setWebsite] = useState('');
  const [withDetails, setWithDetails] = useState(true);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const [failed, setFailed] = useState('');
  const text = useRef<HTMLTextAreaElement>(null);
  const current = TOPICS.find((t) => t.id === topic)!;

  const details = useMemo(() => technicalDetails(navigator.userAgent, screen, devicePixelRatio,
    report?.page || referrerPath(document.referrer, location.origin)), []);
  const sentDetails = topic === 'bug' && withDetails ? details : null;

  useEffect(() => {
    // From "Report this": the caret waits after "What I was doing:".
    if (report && text.current) { const end = text.current.value.length; text.current.focus(); text.current.setSelectionRange(end, end); }
  }, []);

  const choose = (t: Topic) => {
    setTopic(t);
    const url = new URL(location.href);
    url.searchParams.set('topic', t);
    history.replaceState(null, '', url);
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const wrong = problem(message, email);
    setNote(wrong);
    setFailed('');
    if (wrong) { (wrong.startsWith('Check the email') ? document.getElementById('fb-email') : text.current)?.focus(); return; }
    setBusy(true);
    try {
      const res = await fetch(cloudUrl('/feedback'), {
        method: 'POST', credentials: 'omit', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload(topic, message, email, sentDetails, website)), signal: AbortSignal.timeout(20000),
      });
      if (!res.ok) throw Error(await failure(res, 'Forkframe Cloud answered ' + res.status + '.'));
      onSent({ email: email.trim(), topic });
    } catch (err) {
      const why = (err as Error).name === 'TimeoutError' || err instanceof TypeError ? 'Forkframe Cloud could not be reached.' : (err as Error).message;
      setFailed(why);
    } finally {
      setBusy(false);
    }
  };

  const count = message.trim().length;
  return (
    <form className="fb-card" id="feedbackForm" noValidate onSubmit={(e) => void submit(e)} aria-busy={busy}>
      <fieldset className="fb-topics">
        <legend>What is it about?</legend>
        <div className="fb-segments">
          {TOPICS.map((t) => (
            <label key={t.id} className="fb-segment">
              <input type="radio" name="topic" value={t.id} checked={topic === t.id} onChange={() => choose(t.id)} />
              <span>{t.label}</span>
            </label>
          ))}
        </div>
      </fieldset>
      {topic === 'mac' && (
        <p className="fb-hint" id="macHint">
          <MacGlyph />
          <span>A native Mac app is planned, not promised: it gets built if enough people want it. Tell us what you would use it for.</span>
        </p>
      )}
      <div className="fb-field">
        <label htmlFor="fb-message">{current.prompt}</label>
        <textarea id="fb-message" ref={text} name="message" rows={7} required minLength={10} maxLength={MESSAGE_MAX}
          placeholder={current.placeholder} value={message} onChange={(e) => setMessage(e.target.value)}
          aria-describedby="fb-count" aria-invalid={!!note && !note.startsWith('Check the email') || undefined} />
        <small id="fb-count" className={count > MESSAGE_MAX - 200 ? 'fb-count warn' : 'fb-count'}>{count.toLocaleString('en')} / {MESSAGE_MAX.toLocaleString('en')}</small>
      </div>
      <div className="fb-field">
        <label htmlFor="fb-email">Email <span className="fb-optional">optional, if you would like a reply</span></label>
        <input id="fb-email" name="email" type="email" autoComplete="email" inputMode="email" maxLength={254} placeholder="you@example.com"
          value={email} onChange={(e) => setEmail(e.target.value)} aria-invalid={note.startsWith('Check the email') || undefined} />
      </div>
      {topic === 'bug' && (
        <div className="fb-details">
          <label className="fb-check">
            <input type="checkbox" id="fb-tech" checked={withDetails} onChange={(e) => setWithDetails(e.target.checked)} />
            <span>Include technical details <small>browser, screen size and the page you came from</small></span>
          </label>
          {withDetails && (
            <details>
              <summary>See exactly what is sent</summary>
              <pre id="fb-preview">{detailLines(details).join('\n')}</pre>
            </details>
          )}
        </div>
      )}
      {/* For robots only: people never see or fill it, so a message with it is dropped. */}
      <div className="fb-trap" aria-hidden="true">
        <label>Website <input name="website" tabIndex={-1} autoComplete="off" value={website} onChange={(e) => setWebsite(e.target.value)} /></label>
      </div>
      {note && <p className="fb-note" role="alert">{note}</p>}
      {failed && (
        <div className="fb-failed" role="alert" id="fb-failed">
          <p><b>Your message was not sent.</b> {failed.replace(/\s*Email us at \S+ instead\.$/, '')}</p>
          <p className="fb-fallback">
            <a id="fb-mailto" className="button" href={mailto(topic, message, sentDetails)}>Send it by email instead</a>
            <small>Opens your mail app with your message already written in, addressed to {SUPPORT}.</small>
          </p>
        </div>
      )}
      <div className="fb-actions">
        <button type="submit" className="primary" id="fb-send" disabled={busy}>{busy ? 'Sending…' : failed ? 'Try again' : 'Send feedback'}</button>
        <small>Goes to the Forkframe team by email. <a href="/privacy#feedback">Privacy</a></small>
      </div>
    </form>
  );
}

function MacGlyph() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 5.5A1.5 1.5 0 0 1 4.5 4h15A1.5 1.5 0 0 1 21 5.5V16H3Z M1.5 16h21l-1 2.5A1 1 0 0 1 20.6 19H3.4a1 1 0 0 1-.9-.5Z M10 17.5h4" /></svg>
  );
}

function Thanks({ sent, onAgain }: { sent: Sent; onAgain: () => void }) {
  const head = useRef<HTMLHeadingElement>(null);
  useEffect(() => head.current?.focus(), []);
  return (
    <div className="fb-card fb-thanks" id="fb-thanks">
      <svg className="fb-tick" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5L10 17.5L19 7" /></svg>
      <h2 ref={head} tabIndex={-1}>Thank you!</h2>
      <p>Your message is on its way to the people who make Forkframe.
        {sent.email ? <> We can reply to <b>{sent.email}</b>.</> : ' You left no email, so we will not write back, but we read everything.'}</p>
      {sent.topic === 'mac' && <p>Every “I would use it” counts: whether Forkframe for Mac gets built depends on messages like yours.</p>}
      <div className="fb-actions">
        <a className="button primary" href={PATHS.home}>Back to Forkframe</a>
        <button type="button" onClick={onAgain}>Send something else</button>
      </div>
    </div>
  );
}

function Page() {
  const [sent, setSent] = useState<Sent | null>(null);
  const [round, setRound] = useState(0);
  return <>
    <TopBar current="feedback" />
    <main id="feedback">
      <section className="fb-intro">
        <p className="fb-eyebrow">Feedback</p>
        <h1>Tell us what to fix, <em>add or build next.</em></h1>
        <p className="fb-lead">Every message is read by the people who build Forkframe, and it decides what gets fixed and made next.</p>
        <ul className="fb-ways">
          <li><b>Bug</b><span>Something broke, or a result looks wrong. “Report this” next to an error fills this in.</span></li>
          <li><b>Idea</b><span>A tool or setting you miss, or a step that could be simpler.</span></li>
          <li><b>Mac app</b><span>Tell us if you would use a native Forkframe for Mac. It is built only if enough people want it.</span></li>
        </ul>
        <p className="fb-mail">Prefer email? <a href={'mailto:' + SUPPORT}>{SUPPORT}</a></p>
      </section>
      {sent ? <Thanks sent={sent} onAgain={() => { setSent(null); setRound(round + 1); }} /> : <Form key={round} onSent={setSent} />}
    </main>
    <footer>
      <span>Forkframe · file tools in your browser</span>
      <span className="spacer" />
      <a href="/tools">All tools</a><a href="/plans">Plans</a><a href="/privacy">Privacy</a><a href={LINKS.source} target="_blank" rel="noopener">Source</a><a href={PATHS.editor}>Node editor ↗</a>
    </footer>
  </>;
}

createRoot(document.getElementById('root')!).render(<StrictMode><Page /></StrictMode>);
