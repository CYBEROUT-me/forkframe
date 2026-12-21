/** Talking to the Forkframe server (on the site: Forkframe Cloud). */
import { CREDENTIALS, SITE, cloudUrl } from './site';

/** The server answers errors with {"error": "..."}. */
export async function failure(res: Response, fallback: string): Promise<string> {
  try {
    return ((await res.json()) as { error?: string }).error || fallback;
  } catch {
    return fallback;
  }
}

/** POST a file or archive to /api/v1/<endpoint> with a recipe header. */
export async function request(endpoint: string, recipe: unknown, body: BodyInit, fallback = 'Local render failed') {
  const res = await fetch(cloudUrl('/api/v1/' + endpoint), {
    method: 'POST',
    credentials: CREDENTIALS,
    headers: { 'X-Recipe': JSON.stringify(recipe) },
    body,
  });
  if (!res.ok) throw Error(await failure(res, fallback));
  return res;
}

/** Calls to the paid workspace (projects, runs). Present only in the cloud edition. */
export async function workspace<T = Record<string, unknown>>(action: string, body: unknown = {}): Promise<T> {
  const res = await fetch(cloudUrl('/workspace/' + action), {
    method: 'POST',
    credentials: CREDENTIALS,
    headers: { 'X-Forkframe': '1', 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({ error: 'Workspace unavailable' }));
  if (!res.ok) throw Error(data.error);
  return data as T;
}

/** The server marks the page when workspace features (projects) are installed; the site has Cloud's. */
export const hasWorkspace = () => SITE || document.documentElement.hasAttribute('data-workspace');

export function download(blob: Blob, name: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}

/** A file name stem that is safe inside a ZIP. */
export const stem = (name: string, max = 90) =>
  name.replace(/\.[^.]+$/, '').replace(/[^\p{L}\p{N}_-]/gu, '_').slice(0, max);
