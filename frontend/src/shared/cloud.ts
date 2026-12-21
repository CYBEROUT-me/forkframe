/** The visitor's Forkframe Cloud account, as the site shows it: signed in, confirmed, minutes left. */
import { useEffect, useState } from 'react';
import { workspace } from './api';
import { CLOUD, SITE } from './site';

export interface CloudState {
  email: string | null;
  /** Cloud could not be reached. */
  offline?: boolean;
  plan?: 'free' | 'pro';
  verified?: boolean;
  left?: number;
  allowance?: number;
}

let pending: Promise<CloudState> | null = null;
const KNOWN = 'forkframe.cloud';

/**
 * Whether this visitor uses Forkframe Cloud: signed in before, or just back from its dashboard.
 * Others never contact Cloud until a Cloud step is on screen.
 */
export function knownToCloud() {
  try {
    return localStorage.getItem(KNOWN) === '1' || (!!CLOUD && document.referrer.startsWith(CLOUD + '/'));
  } catch {
    return false;
  }
}

function remember(signedIn: boolean) {
  try { if (signedIn) localStorage.setItem(KNOWN, '1'); else localStorage.removeItem(KNOWN); } catch { /* this page only */ }
}

/** Asked once per page; again after the visitor comes back from the dashboard (another tab). */
export function cloudState(fresh = false): Promise<CloudState> {
  if (!pending || fresh) {
    pending = workspace<{ email: string | null }>('session')
      .then(async (s) => { remember(!!s.email); return s.email ? { ...(await workspace<CloudState>('cloud')), email: s.email } : { email: null }; })
      .catch(() => ({ email: null, offline: true }));
  }
  return pending;
}

export function useCloud(): CloudState | null {
  const [state, setState] = useState<CloudState | null>(null);
  useEffect(() => {
    if (!SITE) return;
    let live = true;
    const load = (fresh: boolean) => void cloudState(fresh).then((s) => { if (live) setState(s); });
    load(false);
    // Signing in happens in another tab, so files chosen here stay put; look again on return.
    const back = () => { if (document.visibilityState === 'visible') load(true); };
    document.addEventListener('visibilitychange', back);
    return () => { live = false; document.removeEventListener('visibilitychange', back); };
  }, []);
  return state;
}

export const dashboard = (part = '') => CLOUD + '/dashboard' + part;
