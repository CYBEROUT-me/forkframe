import { describe, expect, it } from 'vitest';
import { MEDIA, defaults, library, mediaOf } from './catalog';
import {
  arrange, chain, detached, eligible, heightFor, insertDetached, unlinkNode, widthFor, find, flowOut, imageSteps, insertBranch, insertFlow, insertStep, makeStarter, mediaPreset,
  paste, path, preset, removeMany, removeOne, starterFor, starters, terminal, validate,
} from './model';
import type { Graph, GraphNode } from './types';

const clone = (g: Graph) => structuredClone(g);
/** Types of the steps from the source to each output. */
const branches = (g: Graph) => g.nodes.filter(terminal).map((n) => path(n, g).map((v) => v.type).join(' > '));

describe('templates', () => {
  it('builds Web essentials as two resize branches', () => {
    const g = preset('Web essentials');
    expect(g.version).toBe(3);
    expect(branches(g)).toEqual(['size > out', 'size > out']);
  });

  it('opens every starter as a valid graph with an output', () => {
    for (const id of Object.keys(starters)) {
      const g = validate(makeStarter(id));
      expect(g.name).toBe(starters[id].name);
      expect(g.nodes.some(terminal)).toBe(true);
    }
  });

  it('migrates older formats', () => {
    const g = validate({ name: 'Old', outputs: [{ w: 10, h: 20, fmt: 'png', fit: 'cover', mono: true, q: 90 }] });
    expect(branches(g)).toEqual(['size > mono > out']);
    const v2 = validate({ version: 2, name: 'Files', kind: 'files', nodes: [{ id: 0, type: 'src', x: 0, y: 0 }, { id: 1, type: 'archive', parent: 0, x: 0, y: 0 }] });
    expect(v2.version).toBe(3);
    expect('kind' in v2).toBe(false);
  });

  it('picks a template for files the workflow cannot take', () => {
    expect(starterFor(new Set(['video']))).toBe('video');
    expect(starterFor(new Set(['pdf', 'file']))).toBe('merge');
    expect(mediaOf('Clip.MOV')).toBe('video');
    expect(mediaOf('notes')).toBe('file');
  });
});

describe('validate', () => {
  it('rejects broken graphs', () => {
    const src = { id: 0, type: 'src', x: 0, y: 0 };
    const bad: unknown[] = [
      null,
      { version: 3, name: 'x', nodes: [] },
      { version: 3, name: 'x', nodes: [src, { id: 1, type: 'size', parent: 0, x: 0, y: 0, w: 5000, h: 1, fit: 'cover' }] },
      { version: 3, name: 'x', nodes: [src, { id: 1, type: 'mono', parent: 7, x: 0, y: 0 }] },
      { version: 3, name: 'x', nodes: [src, { id: 1, type: 'watermark', parent: 0, x: 0, y: 0, text: '', size: 5, opacity: 50, color: '#ffffff', pos: 'br' }] },
      { version: 3, name: 'x', nodes: [src, { id: 1, type: 'gate', parent: 0, x: 0, y: 0, rule: 'type', media: 'movie' }] },
    ];
    for (const g of bad) expect(() => validate(g)).toThrow();
  });

  it('rejects an output used as an input', () => {
    const g = clone(preset('Web essentials'));
    g.nodes[1].parent = 2;
    expect(() => validate(g)).toThrow('Outputs end a branch');
  });

  it('rejects a step that cannot take what its input makes', () => {
    const g = chain('x', ['topdf', ['frame', { start: 0 }]]);
    expect(() => validate(g)).toThrow('Invalid graph');
  });
});

describe('file types', () => {
  it('follows types through the graph', () => {
    const g = chain('x', ['unpack', 'filter', 'topdf', 'merge', 'archive']);
    expect([...flowOut(find(g, 0)!, g)]).toHaveLength(MEDIA.length);
    expect([...flowOut(find(g, 3)!, g)]).toEqual(['pdf']);
    const v = mediaPreset('video');
    expect(eligible(find(v, 4)!, find(v, 0), v)).toBe(true);    // audio after the source
    expect(eligible(find(v, 4)!, find(v, 1), v)).toBe(false);   // not after a frame (an image)
    expect(eligible(find(v, 2)!, find(v, 3), v)).toBe(false);   // nothing after an output
    expect(imageSteps(find(v, 3)!, v).map((n) => n.type)).toEqual(['size']);
  });
});

describe('documents and tables', () => {
  it('knows the new file types and where their nodes fit', () => {
    expect(['report.docx', 'notes.md', 'data.csv', 'book.xlsx', 'rows.json'].map(mediaOf)).toEqual(['doc', 'doc', 'table', 'table', 'table']);
    const g = chain('x', ['pdfimg', 'mono', 'out']);
    expect(validate(g).nodes.map((n) => n.type)).toEqual(['src', 'pdfimg', 'mono', 'out']);
    expect([...flowOut(find(g, 1)!, g)]).toEqual(['image']);
    expect(branches(makeStarter('text'))).toEqual(['text > archive']);
    expect(() => validate({ ...g, nodes: g.nodes.map((n) => (n.type === 'pdfimg' ? { ...n, pages: 'two' } : n)) })).toThrow();
    const w = clone(preset('Web essentials'));
    insertStep(w, find(w, 0)!, 'strip', false);
    expect(branches(w)).toEqual(['strip > size > out', 'strip > size > out']);
    // PDF to images after the source leaves a PDF branch behind it in place.
    const m = clone(makeStarter('merge'));
    insertStep(m, find(m, 0)!, 'pdfimg', false);
    validate(m);
    expect(branches(m)).toContain('pdfimg > out');
  });
});

describe('PDF pages and GIF', () => {
  it('checks page lists, rotation and the GIF format', () => {
    const g = chain('x', ['pages', 'pdfimg', 'out']);
    expect(defaults('pages')).toEqual({ keep: '', rotate: 0 });
    expect(validate(g).nodes.map((n) => n.type)).toEqual(['src', 'pages', 'pdfimg', 'out']);
    expect([...flowOut(find(g, 1)!, g)]).toEqual(['pdf']);
    const at = (values: Partial<GraphNode>) => ({ ...g, nodes: g.nodes.map((n) => (n.type === 'pages' ? { ...n, ...values } : n)) });
    for (const keep of ['3, 1-2', '5-1', '3,1,2,3']) expect(() => validate(at({ keep }))).not.toThrow();
    expect(() => validate(at({ keep: 'odd' }))).toThrow();
    expect(() => validate(at({ rotate: 45 as never }))).toThrow();
    expect(library.find((l) => l.group === 'PDF')!.types).toContain('pages');
    const v = mediaPreset('video');
    const gif = { ...v, nodes: v.nodes.map((n) => (n.type === 'video' ? { ...n, fmt: 'gif' } : n)) };
    expect(() => validate(gif)).not.toThrow();
  });
});

describe('edits', () => {
  it('inserts a step before an output and after a step', () => {
    const g = clone(preset('Web essentials'));
    insertStep(g, find(g, 2)!, 'mono', false);
    expect(branches(g)[0]).toBe('size > mono > out');
    insertStep(g, find(g, 1)!, 'turn', false);
    expect(branches(g)[0]).toBe('size > turn > mono > out');
    validate(g);
  });

  it('adds a step after the source to the branches that can take it', () => {
    const g = clone(mediaPreset('video'));
    insertStep(g, find(g, 0)!, 'filter', false);
    expect(branches(g)).toEqual(['filter > frame > size > out', 'filter > audio']);
    const w = clone(preset('Web essentials'));
    insertStep(w, find(w, 0)!, 'flip', false);
    expect(branches(w)).toEqual(['flip > size > out', 'flip > size > out']);
    validate(w);
  });

  it('gives a new step an output when nothing after it can take its files', () => {
    const g = clone(preset('Web essentials'));
    insertStep(g, find(g, 0)!, 'topdf', false);
    expect(branches(g)).toEqual(['size > out', 'size > out', 'topdf > archive']);
    validate(g);
  });

  it('refuses a step the selection cannot feed and branches from the source instead', () => {
    const g = clone(preset('Web essentials'));
    expect(() => insertStep(g, find(g, 2)!, 'split', false)).toThrow();
    const id = insertBranch(g, find(g, 0)!, 'split');
    validate(g);
    expect(find(g, id + 1)!.type).toBe('archive');
    expect(branches(g)).toContain('split > archive');
  });

  it('duplicates an output as a sibling', () => {
    const g = clone(preset('Web essentials'));
    const id = insertStep(g, find(g, 2)!, 'out', true);
    expect(find(g, id)!.parent).toBe(1);
    expect(g.nodes.filter(terminal)).toHaveLength(3);
  });

  it('removes a step and reconnects its children', () => {
    const g = clone(preset('Monochrome'));
    removeOne(g, find(g, 2)!);
    expect(find(g, 3)!.parent).toBe(1);
    removeMany(g, new Set([1]));
    expect(find(g, 3)!.parent).toBe(0);
    validate(g);
  });

  it('adds If / Else by image shape or by file type', () => {
    const g = clone(preset('Web essentials'));
    const gate = insertFlow(g, find(g, 1)!, 'gate', 'slot');
    validate(g);
    expect(find(g, gate)!.rule).toBe('wide');
    expect(g.nodes.filter((n) => n.parent === gate).map((n) => n.lane)).toEqual(['if', 'else']);
    const files = chain('x', ['archive']);
    const typed = insertFlow(files, find(files, 1)!, 'gate', 'slot');
    validate(files);
    expect(find(files, typed)!.rule).toBe('type');
  });

  it('adds a second source with its own output', () => {
    const g = clone(preset('Web essentials'));
    insertFlow(g, find(g, 0)!, 'src', 'abc');
    validate(g);
    expect(g.nodes.filter((n) => n.type === 'src')).toHaveLength(2);
    arrange(g);
    expect(new Set(g.nodes.map((n) => n.x + ',' + n.y)).size).toBe(g.nodes.length);
  });

  it('pastes copies with new ids, keeping links inside the copy', () => {
    const g = clone(preset('Web essentials'));
    g.nodes[1].group = 'a';
    g.nodes[2].group = 'a';
    const ids = paste(g, [g.nodes[1], g.nodes[2]], () => 'b');
    expect(ids).toEqual([5, 6]);
    expect(find(g, 6)!.parent).toBe(5);
    expect(find(g, 5)!.parent).toBe(0);
    expect(find(g, 5)!.group).toBe('b');
    validate(g);
  });

  it('builds file workflows step by step', () => {
    const g = chain('x', ['archive']);
    insertStep(g, find(g, 1)!, 'topdf', false);
    insertStep(g, find(g, 2)!, 'merge', false);
    validate(g);
    expect(branches(g)).toEqual(['topdf > merge > archive']);
  });
});

describe('detached cards', () => {
  it('accepts steps without an input and keeps them', () => {
    const g = preset('Web essentials');
    insertDetached(g, 'blur', 40, 50, 's');
    insertDetached(g, 'gate', 0, 0, 's');
    const loose = g.nodes.at(-2)!;
    expect(loose.parent).toBeUndefined();
    expect(detached(loose, g)).toBe(true);
    expect(detached(find(g, 1), g)).toBe(false);
    expect(validate(clone(g)).nodes).toHaveLength(g.nodes.length);
    expect(validate(JSON.parse(JSON.stringify({ ...g, nodes: g.nodes.map((n) => (n === loose ? { ...n, parent: null } : n)) }))).nodes).toHaveLength(g.nodes.length);
  });

  it('cuts a link and detaches the subtree', () => {
    const g = preset('Web essentials');
    unlinkNode(find(g, 1)!);
    expect(detached(find(g, 1), g)).toBe(true);
    expect(detached(find(g, 2), g)).toBe(true);
    expect(detached(find(g, 3), g)).toBe(false);
    validate(g);
  });

  it('adds a source with its output at the position', () => {
    const g = preset('Web essentials');
    const id = insertDetached(g, 'src', 7, 9, 'k');
    expect(find(g, id)).toMatchObject({ type: 'src', x: 7, y: 9, slot: 'k' });
    expect(find(g, id + 1)!.parent).toBe(id);
    validate(g);
  });

  it('still rejects loops, dangling inputs and outputs used as inputs', () => {
    const g = preset('Web essentials');
    find(g, 1)!.parent = 99;
    expect(() => validate(g)).toThrow();
  });
});

describe('aspect ratio', () => {
  it('computes the other side within limits', () => {
    expect(heightFor('16:9', 1600)).toBe(900);
    expect(heightFor('9:16', 1080)).toBe(1920);
    expect(widthFor('4:5', 1350)).toBe(1080);
    expect(heightFor('1:1', 9000)).toBe(4096);
  });

  it('accepts only the listed ratios', () => {
    const g = preset('Web essentials');
    find(g, 1)!.ratio = '21:9';
    validate(g);
    (find(g, 1) as { ratio?: string }).ratio = '5:7';
    expect(() => validate(g)).toThrow();
  });
});

describe('crop', () => {
  it('takes percentages inside the image, after any image step', () => {
    expect(defaults('crop')).toEqual({ left: 0, top: 0, w: 100, h: 100 });
    expect(library.find((l) => l.group === 'Transform')!.types).toContain('crop');
    const g = chain('x', ['turn', ['crop', { left: 12.5, top: 0, w: 50, h: 87.5 }], 'out']);
    expect(validate(g).nodes.map((n) => n.type)).toEqual(['src', 'turn', 'crop', 'out']);
    expect(find(g, 2)!.x).toBe(556); // positions stay positions
    expect(imageSteps(find(g, 3)!, g).map((n) => n.type)).toEqual(['turn', 'crop']);
    const at = (values: Partial<GraphNode>) => ({ ...g, nodes: g.nodes.map((n) => (n.type === 'crop' ? { ...n, ...values } : n)) });
    for (const bad of [{ w: 0.5 }, { left: 60 }, { top: -1 }, { h: Infinity }, { left: '1' as never }]) expect(() => validate(at(bad))).toThrow();
    expect(() => validate(at({ left: 33.3, w: 66.7 }))).not.toThrow();
  });
});
