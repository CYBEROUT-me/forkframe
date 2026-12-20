import { describe, expect, it } from 'vitest';
import { actions, actionsFor, grouped, groupNames, initialValues, type FileInfo } from './actions';
import { mediaOf } from '../graph/catalog';

const file = (name: string, facts?: FileInfo['facts']): FileInfo => ({ name, media: mediaOf(name), facts });
const ids = (files: FileInfo[]) => actionsFor(files).map((a) => a.id);
const none = { metadata: { state: 'none' as const, gps: false, kinds: [] } };
const found = { metadata: { state: 'found' as const, gps: true, kinds: ['EXIF'] } };

describe('quick actions', () => {
  it('puts every action in a group with an icon', () => {
    for (const a of actions) {
      expect(groupNames).toContain(a.group);
      expect(a.icon.length).toBeGreaterThan(10);
    }
    expect(new Set(actions.map((a) => a.id)).size).toBe(actions.length);
  });

  it('groups the offered actions in display order', () => {
    const g = grouped(actionsFor([file('a.png'), file('b.png')]));
    expect(g.map(([name]) => name)).toEqual(['Convert', 'Edit', 'Extract', 'Privacy', 'Organize']);
    expect(g[0][1][0].id).toBe('convert-image');
  });

  it('offers by file type', () => {
    expect(ids([file('a.png')])).toContain('resize');
    expect(ids([file('a.png')])).not.toContain('trim');
    expect(ids([file('a.csv')])).toEqual(['convert-table', 'office']);
    expect(ids([file('a.pdf'), file('b.png')])).toEqual(['privacy', 'ocr', 'redact', 'rename', 'zip']);
  });

  it('does not offer a ZIP of one file, or merge of one PDF', () => {
    expect(ids([file('a.zip')])).toEqual(['extract']);
    expect(ids([file('a.pdf')])).not.toContain('merge');
    expect(ids([file('a.pdf'), file('b.pdf')])).toContain('merge');
    expect(ids([file('a.pdf')])).not.toContain('zip');
  });

  it('hides Remove metadata only when every file is known to have none', () => {
    expect(ids([file('a.jpg')])).toContain('privacy');
    expect(ids([file('a.jpg', none)])).not.toContain('privacy');
    expect(ids([file('a.jpg', found)])).toContain('privacy');
    expect(ids([file('a.jpg', none), file('b.jpg')])).toContain('privacy');
    expect(ids([file('a.jpg', none), file('b.jpg', found)])).toContain('privacy');
    expect(ids([file('a.jpg', { metadata: { state: 'unknown', gps: false, kinds: [] } })])).toContain('privacy');
  });

  it('hides Split for a one-page PDF', () => {
    expect(ids([file('a.pdf', { pages: 1 })])).not.toContain('split');
    expect(ids([file('a.pdf', { pages: 2 })])).toContain('split');
    expect(ids([file('a.pdf')])).toContain('split');
    expect(ids([file('a.pdf', { pages: 1 }), file('b.pdf', { pages: 3 })])).toContain('split');
  });

  it('does not offer converting to the format a file already has', () => {
    const options = (files: FileInfo[], id: string) => actionsFor(files).find((a) => a.id === id)!.fields.find((f) => f.key === 'fmt')!.options!.map(([v]) => v);
    expect(options([file('a.png')], 'convert-image')).toEqual(['webp', 'jpeg', 'avif', 'gif']);
    expect(options([file('a.JPG'), file('b.jpeg')], 'convert-image')).not.toContain('jpeg');
    expect(options([file('a.png'), file('b.jpg')], 'convert-image')).toContain('png');
    expect(options([file('a.csv')], 'convert-table')).toEqual(['xlsx', 'json']);
    expect(options([file('a.mp3')], 'extract-audio')).toEqual(['m4a', 'wav']);
    // The default moves off the removed format.
    const webp = actionsFor([file('a.webp')]).find((a) => a.id === 'convert-image')!;
    expect(webp.fields[0].options!.map(([v]) => v)).not.toContain('webp');
    expect(initialValues(webp).fmt).toBe('jpeg');
    // Resizing may keep the format: it is not a conversion.
    expect(options([file('a.png')], 'resize')).toContain('png');
  });

  it('keeps every action usable for a mixed batch of one kind', () => {
    for (const a of actionsFor([file('a.png'), file('b.png')])) expect(a.fields.every((f) => f.kind !== 'select' || f.options!.length > 0)).toBe(true);
  });
});
