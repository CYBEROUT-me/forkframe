/** The labelled facts shown next to a preview. */
import type { Media } from '../graph/types';
import { duration, formatLabel, kb } from './format';
import type { Facts } from './inspect';

export const typeNames: Record<Media, string> = {
  image: 'Image', video: 'Video', audio: 'Audio', pdf: 'PDF document', table: 'Table', doc: 'Document', office: 'Office file', zip: 'ZIP archive', file: 'File',
};

/** What only the browser's own player or decoder can tell. */
export interface Live { width?: number; height?: number; duration?: number }

const n = (x: number) => x.toLocaleString('en-US');

export function metadataLine(m: NonNullable<Facts['metadata']>): string {
  if (m.state === 'none') return 'None found';
  if (m.state === 'unknown') return 'Not checked for this format';
  return [m.gps ? 'GPS location' : '', m.camera ? 'Camera ' + m.camera : '', m.taken ? 'Taken ' + m.taken : '', m.kinds.join(', ')].filter(Boolean).join(' · ');
}

/** Rows of [label, value]. Nothing is invented: a fact that was not read is left out. */
export function details(file: { name: string; size: number; lastModified?: number }, media: Media, facts?: Facts, live: Live = {}): [string, string][] {
  const rows: [string, string][] = [['Type', typeNames[media] + ' · ' + formatLabel(file.name)], ['Size', kb(file.size)]];
  const add = (label: string, value?: string | number | false | null) => { if (value !== undefined && value !== false && value !== null && value !== '') rows.push([label, String(value)]); };
  if (live.width && live.height) add('Dimensions', `${n(live.width)} × ${n(live.height)} px`);
  if (live.duration) add('Duration', duration(live.duration));
  if (facts?.metadata) add('Metadata', metadataLine(facts.metadata));
  if (media === 'pdf' && facts) {
    add('Pages', facts.pages ?? 'Unknown');
    add('Title', facts.title);
    add('Author', facts.author);
    add('Protection', facts.encrypted && 'Password protected');
  }
  if (facts?.grid) {
    const g = facts.grid, data = Math.max(0, g.total - (g.header ? 1 : 0));
    add('Rows', n(data) + (g.more ? '+' : ''));
    add('Columns', n(g.columns));
    add('Sheet', g.sheet);
  }
  if (facts?.zip) {
    add('Files', n(facts.zip.total));
    add('Unpacked', kb(facts.zip.size));
  }
  if (facts?.text) {
    add('Lines', n(facts.text.lines) + (facts.text.more ? '+' : ''));
    add('Words', n(facts.text.words) + (facts.text.more ? '+' : ''));
  }
  if (file.lastModified) add('Modified', new Date(file.lastModified).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' }));
  return rows;
}
