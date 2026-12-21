/** The bar at the top of every React page: logo, links and the account menu. */
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { hasWorkspace, workspace } from './api';
import { cloudState, knownToCloud } from './cloud';
import { PATHS, SITE, cloudUrl } from './site';
import { Logo } from './ui';
import './topbar.css';

export type Page = 'home' | 'projects' | 'editor' | 'admin' | 'feedback';

type Session = { email: string | null; role: string | null; organization: boolean; password: boolean };

/** Who is signed in. Null while unknown, and always null in the Community edition. */
function useSession(): [Session | null, boolean, () => void] {
  const [session, setSession] = useState<Session | null>(null);
  // On the site, only visitors who use Forkframe Cloud ask it who is signed in.
  const asks = hasWorkspace() && (!SITE || knownToCloud());
  const [loading, setLoading] = useState(asks);
  useEffect(() => {
    if (!asks) return;
    let live = true;
    (SITE ? cloudState().then((c) => ({ email: c.email, role: null, organization: false, password: true })) : workspace<Session>('session'))
      .then((s) => { if (live) setSession(s); })
      .catch(() => {})
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, []);
  return [session, loading, () => setSession((s) => s && { ...s, email: null, role: null })];
}

type Theme = 'system' | 'light' | 'dark';
const THEME = 'forkframe.theme';
const readTheme = (): Theme => { try { const t = localStorage.getItem(THEME); return t === 'light' || t === 'dark' ? t : 'system'; } catch { return 'system'; } };

/** Light, dark or as the system says. The choice is applied before the page paints (see the HTML pages). */
function ThemeSwitch() {
  const [theme, setTheme] = useState<Theme>(readTheme);
  const next: Record<Theme, Theme> = { system: 'light', light: 'dark', dark: 'system' };
  const names: Record<Theme, string> = { system: 'Theme: as the system', light: 'Theme: light', dark: 'Theme: dark' };
  const icons: Record<Theme, string> = {
    system: 'M12 3A9 9 0 1 0 12 21Z M12 3A9 9 0 0 1 12 21',
    light: 'M12 8A4 4 0 1 0 12 16A4 4 0 1 0 12 8 M12 2V4 M12 20V22 M4.9 4.9L6.3 6.3 M17.7 17.7L19.1 19.1 M2 12H4 M20 12H22 M4.9 19.1L6.3 17.7 M17.7 6.3L19.1 4.9',
    dark: 'M20 14.5A8 8 0 1 1 9.5 4A6.5 6.5 0 0 0 20 14.5Z',
  };
  const change = () => {
    const t = next[theme];
    setTheme(t);
    if (t === 'system') delete document.documentElement.dataset.theme; else document.documentElement.dataset.theme = t;
    try { if (t === 'system') localStorage.removeItem(THEME); else localStorage.setItem(THEME, t); } catch { /* this page only */ }
  };
  return (
    <button className="ff-theme" id="theme" onClick={change} title={names[theme] + ' · click to change'} aria-label={names[theme]}>
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d={icons[theme]} /></svg>
    </button>
  );
}

/**
 * Props: `current` marks the link of this page; `loading` shows the slim progress line
 * while the page loads its own data (the bar also shows it while the account loads and after a link is clicked).
 */
export function TopBar({ current, loading = false }: { current: Page; loading?: boolean }) {
  const [session, sessionLoading, forget] = useSession();
  const [open, setOpen] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [dialog, setDialog] = useState(false);
  const holder = useRef<HTMLDivElement>(null);
  const workspaceOn = hasWorkspace();
  const signedIn = !!session?.email;
  const admin = session?.organization && session.role === 'admin';

  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (!holder.current?.contains(e.target as Node)) setOpen(false); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', key);
    return () => { document.removeEventListener('mousedown', away); document.removeEventListener('keydown', key); };
  }, [open]);

  useEffect(() => {
    const show = (e: PageTransitionEvent) => { if (e.persisted) setLeaving(false); };
    window.addEventListener('pageshow', show);
    return () => window.removeEventListener('pageshow', show);
  }, []);

  const signOut = async () => {
    try { await workspace('logout'); } catch { /* the session is gone either way */ }
    try { localStorage.removeItem('forkframe.cloud'); } catch { /* this page only */ }
    forget();
    if (SITE) location.reload(); else location.href = '/dashboard';
  };
  const link = (page: Page, href: string, text: string, id?: string) => (
    <a className="ff-link" id={id} href={href} aria-current={current === page ? 'page' : undefined}
      onClick={(e) => { if (current !== page && !e.defaultPrevented && !e.metaKey && !e.ctrlKey && !e.shiftKey && e.button === 0) setLeaving(true); }}>{text}</a>
  );
  // On the site, accounts live on Forkframe Cloud: signing in there returns here.
  const next = encodeURIComponent(SITE ? location.origin + location.pathname + location.search : location.pathname + location.search);

  return (
    <div className="ff-bar" role="navigation" aria-label="Forkframe">
      <a className="ff-brand" href={PATHS.home} aria-label="Forkframe home"><Logo size={26} />Forkframe</a>
      <div className="ff-links">
        {link('home', PATHS.home, 'Home')}
        {workspaceOn && link('projects', cloudUrl('/dashboard'), 'Projects', 'dashboard')}
        {link('editor', PATHS.editor, 'Editor')}
        {SITE && <a className="ff-link" id="pricing" href="/plans">Pricing</a>}
        {admin && link('admin', '/admin', 'Admin', 'adminLink')}
      </div>
      <span className="ff-space" />
      <ThemeSwitch />
      {workspaceOn && !sessionLoading && (signedIn ? (
        <div className="ff-account" ref={holder}>
          <button className="ff-who" id="account" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
            <span className="ff-avatar" aria-hidden="true">{session!.email![0]}</span>
            <span className="ff-email">{session!.email}</span>
            <svg className="ff-caret" viewBox="0 0 10 10" aria-hidden="true"><path d="M2 4l3 3 3-3" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg>
          </button>
          <div className="ff-menu" role="menu" data-open={open || undefined}>
            <div className="ff-menu-head"><b id="email">{session!.email}</b>{session!.role && <span className="ff-role" id="role">{session!.role}</span>}</div>
            <button className="ff-item" role="menuitem" id="accountSettings" onClick={() => { setOpen(false); setDialog(true); }}>Account settings</button>
            <button className="ff-item" role="menuitem" id="logout" onClick={() => void signOut()}>Sign out</button>
          </div>
        </div>
      ) : <a className="ff-signin" id="signin" href={cloudUrl('/dashboard?next=' + next)}>Sign in</a>)}
      <div className="ff-progress" role="progressbar" aria-label="Loading" aria-hidden={!(loading || sessionLoading || leaving)}
        data-active={(loading || sessionLoading || leaving) || undefined} />
      {session?.email && <AccountDialog open={dialog} session={session} onClose={() => setDialog(false)} />}
    </div>
  );
}

function AccountDialog({ open, session, onClose }: { open: boolean; session: Session; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [note, setNote] = useState<{ text: string; ok: boolean }>({ text: '', ok: false });
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const d = ref.current!;
    if (open && !d.open) { setNote({ text: '', ok: false }); d.showModal(); }
    if (!open && d.open) d.close();
  }, [open]);
  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const data = new FormData(form);
    setBusy(true);
    try {
      await workspace('password', { old: data.get('old'), new: data.get('new') });
      form.reset();
      setNote({ text: 'Password changed.', ok: true });
    } catch (err) {
      setNote({ text: (err as Error).message, ok: false });
    } finally {
      setBusy(false);
    }
  };
  return (
    <dialog ref={ref} className="ff-account-dialog" onClose={onClose}>
      <h2>Account settings</h2>
      <p>{session.email}{session.role ? ' · ' + session.role : ''}</p>
      {session.password ? (
        <form onSubmit={(e) => void submit(e)}>
          <label>Current password<input name="old" type="password" required autoComplete="current-password" /></label>
          <label>New password<input name="new" type="password" required minLength={10} maxLength={256} autoComplete="new-password" placeholder="At least 10 characters" /></label>
          <div className={'ff-note' + (note.ok ? ' ok' : '')} role="alert">{note.text}</div>
          <div className="ff-actions">
            <button type="button" onClick={onClose}>Close</button>
            <button className="primary" disabled={busy}>Change password</button>
          </div>
        </form>
      ) : (
        <>
          <p>You sign in with single sign-on, so there is no password to change here.</p>
          <div className="ff-actions"><button type="button" onClick={onClose}>Close</button></div>
        </>
      )}
    </dialog>
  );
}
