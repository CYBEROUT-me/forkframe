import { describe, expect, it } from 'vitest';
import { addRecent, clearRecent, KEY, LIMIT, loadRecent } from './history';

const memory = () => {
  const data = new Map<string, string>();
  return { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v), removeItem: (k: string) => void data.delete(k), data };
};
const run = (n: number, files = 1) => ({
  time: n, action: 'Resize', result: `out-${n}.webp`,
  files: Array.from({ length: files }, (_, i) => ({ name: `photo-${i}.png`, size: 1000 * (i + 1), type: 'PNG' })),
});

describe('recent runs', () => {
  it('keeps the newest twenty, newest first', () => {
    const store = memory();
    for (let i = 1; i <= LIMIT + 5; i++) addRecent(run(i), store);
    const list = loadRecent(store);
    expect(list).toHaveLength(LIMIT);
    expect(list[0].time).toBe(LIMIT + 5);
    expect(list[LIMIT - 1].time).toBe(6);
  });

  it('stores metadata only and names at most five files', () => {
    const store = memory();
    addRecent({ ...run(1, 8), files: run(1, 8).files.map((f) => ({ ...f, content: 'SECRET' })) } as ReturnType<typeof run>, store);
    const raw = store.data.get(KEY)!;
    expect(raw).not.toContain('SECRET');
    const [entry] = loadRecent(store);
    expect(entry.files).toHaveLength(5);
    expect(entry.count).toBe(8);
    expect(Object.keys(entry.files[0]).sort()).toEqual(['name', 'size', 'type']);
  });

  it('clears, and survives garbage and a failing store', () => {
    const store = memory();
    addRecent(run(1), store);
    expect(clearRecent(store)).toEqual([]);
    expect(loadRecent(store)).toEqual([]);
    store.setItem(KEY, '{nope');
    expect(loadRecent(store)).toEqual([]);
    store.setItem(KEY, JSON.stringify([{ bad: true }, { ...run(2), id: 'x', count: 1 }]));
    expect(loadRecent(store)).toHaveLength(1);
    const broken = { getItem: () => null, setItem: () => { throw Error('full'); }, removeItem: () => { throw Error('no'); } };
    expect(addRecent(run(3), broken)).toHaveLength(1);
    expect(clearRecent(broken)).toEqual([]);
  });
});
