/**
 * The "Recent" list: the last runs on this browser. Only names, sizes and types are stored,
 * never file contents, and only in localStorage.
 */
export const KEY = 'forkframe.recent';
export const LIMIT = 20;
/** Files named per run; the rest is only counted. */
const NAMED = 5;

export interface RecentFile { name: string; size: number; type: string }
export interface Recent {
  id: string;
  /** Milliseconds since 1970. */
  time: number;
  action: string;
  files: RecentFile[];
  /** How many files were dropped, which may be more than are named. */
  count: number;
  result: string;
  /** The quick action, to use it again; absent for older entries. */
  actionId?: string;
  /** Its choices and numbers. Text the person typed (watermarks, words to redact) is never stored. */
  values?: Record<string, string | number>;
}

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

const valid = (r: unknown): r is Recent => {
  const x = r as Recent;
  return !!x && typeof x.time === 'number' && typeof x.action === 'string' && typeof x.result === 'string' && Array.isArray(x.files);
};

export function loadRecent(store: Store = localStorage): Recent[] {
  try {
    const list = JSON.parse(store.getItem(KEY) ?? '[]');
    return Array.isArray(list) ? list.filter(valid).slice(0, LIMIT) : [];
  } catch {
    return [];
  }
}

/** Add a run in front, keep the newest LIMIT, and return the new list. Storage failures are ignored. */
export function addRecent(entry: Omit<Recent, 'id' | 'files' | 'count'> & { files: RecentFile[] }, store: Store = localStorage): Recent[] {
  const values = entry.values && Object.fromEntries(Object.entries(entry.values)
    .filter(([, v]) => typeof v === 'number' || (typeof v === 'string' && v.length <= 20)).slice(0, 12));
  const item: Recent = {
    ...entry,
    values,
    id: entry.time.toString(36) + Math.random().toString(36).slice(2, 6),
    count: entry.files.length,
    files: entry.files.slice(0, NAMED).map(({ name, size, type }) => ({ name: name.slice(0, 200), size, type })),
  };
  const list = [item, ...loadRecent(store)].slice(0, LIMIT);
  try { store.setItem(KEY, JSON.stringify(list)); } catch { /* private mode or full: the list lives on the page only */ }
  return list;
}

export function clearRecent(store: Store = localStorage): Recent[] {
  try { store.removeItem(KEY); } catch { /* nothing to do */ }
  return [];
}
