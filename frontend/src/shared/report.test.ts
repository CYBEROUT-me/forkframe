import { describe, expect, it } from 'vitest';
import { REPORT_LIMIT, clip, reportable, stashReport, takeReport } from './report';

function memory() {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    removeItem: (k: string) => void data.delete(k),
  };
}

describe('report', () => {
  it('cuts long errors to the limit', () => {
    expect(clip('  short  ')).toBe('short');
    const long = clip('x'.repeat(2000));
    expect(long.length).toBe(REPORT_LIMIT);
    expect(long.endsWith('…')).toBe(true);
  });

  it('reports real failures, not stops or account limits', () => {
    expect(reportable(new Error('The job failed'))).toBe(true);
    expect(reportable(Object.assign(new Error('Server error'), { status: 500 }))).toBe(true);
    expect(reportable(new Error('Cancelled'))).toBe(false);
    expect(reportable(Object.assign(new Error('x'), { name: 'AbortError' }))).toBe(false);
    expect(reportable(Object.assign(new Error('Sign in'), { signin: true, status: 401 }))).toBe(false);
    expect(reportable(Object.assign(new Error('Minutes used'), { status: 402 }))).toBe(false);
    expect(reportable(null)).toBe(false);
  });

  it('hands the error to the feedback page once', () => {
    const s = memory();
    stashReport('Export stopped · ' + 'y'.repeat(900), '/editor', s, 1000);
    const r = takeReport(s, 2000)!;
    expect(r.page).toBe('/editor');
    expect(r.error.length).toBe(REPORT_LIMIT);
    expect(takeReport(s, 2000)).toBeNull();
  });

  it('ignores old or broken notes', () => {
    const s = memory();
    stashReport('Old error', '/', s, 0);
    expect(takeReport(s, 60 * 60 * 1000)).toBeNull();
    s.setItem('forkframe.report', '{not json');
    expect(takeReport(s)).toBeNull();
    s.setItem('forkframe.report', JSON.stringify({ error: 42, at: Date.now() }));
    expect(takeReport(s)).toBeNull();
  });
});
