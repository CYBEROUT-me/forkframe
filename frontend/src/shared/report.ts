/**
 * "Report this" next to a failed run: the error text goes to the feedback page (/feedback?topic=bug)
 * through sessionStorage, never in the address, and the form starts with it. Site only.
 */
const KEY = 'forkframe.report';
export const REPORT_LIMIT = 500;
/** A note older than this is from another visit and is ignored. */
const FRESH_MS = 30 * 60 * 1000;

export type Report = { error: string; page: string; at: number };

/** At most `limit` characters, cut at the end with an ellipsis. */
export function clip(text: string, limit = REPORT_LIMIT): string {
  const t = text.trim();
  return t.length <= limit ? t : t.slice(0, limit - 1).trimEnd() + '…';
}

/** Errors worth a report: not a stop the person asked for, nor a sign-in, plan or size limit. */
export function reportable(error: unknown): boolean {
  const e = error as { name?: string; message?: string; signin?: boolean; status?: number } | null;
  if (!e || !e.message) return false;
  if (e.name === 'AbortError' || e.message === 'Cancelled' || e.signin) return false;
  return ![401, 402, 403, 413, 429].includes(e.status ?? 0);
}

/** Keep the error for the feedback page of this tab (and of tabs this one opens). */
export function stashReport(error: string, page: string, storage: Pick<Storage, 'setItem'> = sessionStorage, now = Date.now()) {
  try { storage.setItem(KEY, JSON.stringify({ error: clip(error), page, at: now } satisfies Report)); } catch { /* storage blocked: the form starts empty */ }
}

/** The kept error, once: reading removes it. */
export function takeReport(storage: Pick<Storage, 'getItem' | 'removeItem'> = sessionStorage, now = Date.now()): Report | null {
  try {
    const raw = storage.getItem(KEY);
    if (!raw) return null;
    storage.removeItem(KEY);
    const r = JSON.parse(raw) as Partial<Report>;
    if (typeof r.error !== 'string' || !r.error || typeof r.at !== 'number' || now - r.at > FRESH_MS || r.at > now + 60_000) return null;
    return { error: clip(r.error), page: typeof r.page === 'string' ? r.page.slice(0, 200) : '', at: r.at };
  } catch {
    return null;
  }
}

export const REPORT_URL = '/feedback?topic=bug';

/**
 * Click handler of a "Report this" link (href REPORT_URL): keep the error and open the form in a new
 * tab, which gets a copy of this tab's sessionStorage, so the work on this page stays.
 */
export function openReport(event: { preventDefault(): void }, error: string) {
  stashReport(error, location.pathname);
  event.preventDefault();
  const tab = window.open(REPORT_URL, '_blank');
  if (!tab) location.href = REPORT_URL;
}
