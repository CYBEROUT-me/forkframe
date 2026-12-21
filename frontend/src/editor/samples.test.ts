import { describe, expect, it } from 'vitest';
import { accepts, mediaOf } from '../graph/catalog';
import { makeStarter, starters } from '../graph/model';
import { SAMPLES } from './samples';

/** Whether the first steps of a template take a file of this name. */
const takes = (id: string, name: string) => {
  const first = makeStarter(id).nodes.filter((n) => n.parent === 0);
  return first.length > 0 && first.every((n) => accepts(n.type, mediaOf(name)));
};

describe('template samples', () => {
  it('fit their templates', () => {
    for (const [id, name] of Object.entries(SAMPLES)) expect(takes(id, name), id).toBe(true);
  });

  it('cover every template the sample image does not fit', () => {
    const left = Object.keys(starters).filter((id) => !SAMPLES[id] && !takes(id, 'Orbit.png'));
    expect(left).toEqual([]);
  });
});
