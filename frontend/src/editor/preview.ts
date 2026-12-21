/**
 * Card and inspector previews: follow the current file of a source down to a node,
 * the way the server will process it, and draw what arrives there.
 */
import { accepts, kinds, mediaLabels, takes } from '../graph/catalog';
import { detached, find, imageStep, path, rootOf, starters } from '../graph/model';
import type { GraphNode, ImageJobStep, Media } from '../graph/types';
import { execute, measure, paint, sizeAfter, type Picture } from '../render/canvas';
import { SAMPLES } from './samples';
import { frameFor, itemFor, pageFor, slotOf, useEditor } from './store';

const get = useEditor.getState;

export type Trace =
  | { kind: 'image'; base: Picture; steps: GraphNode[]; name: string }
  | { kind: 'file'; media: Media; name: string; note: string }
  | { kind: 'skipped'; reason: string }
  | { kind: 'wait'; text: string };

const stem = (name: string) => name.replace(/\.[^.]*$/, '') || 'file';
const ext = (name: string) => (name.includes('.') ? name.split('.').pop()!.toLowerCase() : '');

/** Whether a file matches an If / Else test (image size tests use the original). */
function matches(gate: GraphNode, media: Media, img: Picture | null): boolean {
  if (gate.rule === 'type') return media === gate.media;
  if (media !== 'image' || !img) return false;
  const { width: w, height: h } = img;
  return gate.rule === 'wide' ? w > h : gate.rule === 'portrait' ? h > w : gate.rule === 'square' ? w === h : w >= gate.limit!;
}

/** What node n receives and makes from the current file of its source. */
export function trace(n: GraphNode, live?: Partial<GraphNode>): Trace {
  const g = get().graph, root = rootOf(n, g), item = itemFor(n);
  if (detached(n, g)) return { kind: 'wait', text: 'Not connected' };
  if (!item) return { kind: 'wait', text: 'Choose files' };
  if (item.error) return { kind: 'wait', text: 'Cannot preview' };
  let media = item.media, name = item.name, steps: GraphNode[] = [];
  let base: Picture | null = item.img, original = item.img;
  let note = '';
  let reshaped = false;
  let parent: GraphNode = root;
  for (const raw of path(n, g)) {
    const v = raw.id === n.id && live ? { ...raw, ...live } : raw;
    if (parent.type === 'gate' && matches(parent, media, original) === (v.lane === 'else')) {
      return { kind: 'skipped', reason: 'Other branch' };
    }
    if (!accepts(v.type, media)) return { kind: 'skipped', reason: 'Takes ' + takes(v.type) };
    switch (v.type) {
      case 'frame': {
        const frame = frameFor(slotOf(root), v.start!);
        if (typeof frame === 'string' || !frame) return { kind: 'wait', text: frame ?? 'Choose a video' };
        base = original = frame; media = 'image'; name = stem(name) + '.png'; steps = [];
        break;
      }
      case 'filter': {
        const list = v.extensions!.split(',').map((x) => x.trim().toLowerCase().replace(/^\./, '')).filter(Boolean);
        if (!name.toLowerCase().includes(v.contains!.toLowerCase()) || (list.length && !list.includes(ext(name)))) {
          return { kind: 'skipped', reason: 'Filtered out' };
        }
        break;
      }
      case 'rename': name = v.pattern!.replaceAll('{n}', '001').replaceAll('{name}', stem(name)) + (ext(name) ? '.' + ext(name) : ''); break;
      case 'topdf': media = 'pdf'; name = stem(name) + '.pdf'; note = '1 page per image'; break;
      case 'merge': name = 'merged.pdf'; note = 'All PDFs in one'; break;
      case 'split': name = stem(name) + '-001.pdf'; note = 'One PDF per page'; break;
      case 'shrink': note = 'Recompressed'; break;
      case 'pages': {
        name = stem(name) + '.pdf'; reshaped ||= !!v.keep!.trim() || !!v.rotate;
        note = (v.keep!.trim() ? 'Pages ' + v.keep!.trim() : 'All pages') + (v.rotate ? ' · turned ' + v.rotate + '°' : '');
        break;
      }
      case 'strip': note = 'Metadata removed'; break;
      case 'pdfimg': {
        const page = media === 'pdf' && name === item.name && !reshaped ? pageFor(slotOf(root)) : null;
        if (typeof page === 'string') return { kind: 'wait', text: page };
        base = original = page; media = 'image'; name = stem(name) + '-001.png'; steps = []; note = 'One image per page';
        break;
      }
      case 'table': media = 'table'; name = stem(name) + '.' + v.fmt; note = 'Saved as ' + v.fmt!.toUpperCase(); break;
      case 'text': media = 'doc'; name = stem(name) + '.txt'; note = 'Plain text'; break;
      case 'ocr': media = 'pdf'; name = stem(name) + '.pdf'; note = 'Searchable PDF · read on the server'; break;
      case 'docpdf': media = 'pdf'; name = stem(name) + '.pdf'; note = v.pdfa ? 'PDF/A' : 'PDF'; break;
      case 'pdfa': note = 'PDF/A-2b'; break;
      // Done on the server: images show no preview after these.
      case 'redact': base = null; note = 'Personal data blacked out'; break;
      case 'faces': base = null; note = 'Faces hidden on the server'; break;
      case 'unpack': return { kind: 'file', media: 'file', name: 'Files from ' + name, note: 'Contents are known on export' };
      case 'out': name = stem(name) + '.' + v.fmt; break;
      case 'video': case 'audio': media = v.type; name = stem(name) + '.' + v.fmt; note = range(v); break;
      default: if (imageStep(v.type)) steps.push(v);
    }
    parent = v;
  }
  if (media === 'image' && base) return { kind: 'image', base, steps, name };
  return { kind: 'file', media, name, note };
}

const range = (v: GraphNode) => v.start + ' s — ' + (v.end ? v.end + ' s' : 'end');

export const imageRun = (steps: GraphNode[]) => steps as unknown as ImageJobStep[];

export function dimensions(t: Trace): string {
  return t.kind === 'image' ? measure(t.base, imageRun(t.steps)) : '';
}

const rules = { wide: 'Landscape', portrait: 'Portrait', square: 'Square', width: 'Width ≥ ', type: '' } as const;

/** The second line of a card. */
export function describe(n: GraphNode): string {
  const g = get().graph;
  if (n.type === 'src') {
    const batch = get().batches[slotOf(n)], item = itemFor(n);
    if (batch?.files.length) return batch.files.length > 1 ? batch.files.length + ' files · ' + item?.name : item?.name ?? '';
    const s = get(), own = s.starter && g.name === starters[s.starter].name ? SAMPLES[s.starter] : '';
    return n.id ? 'Choose files' : 'Sample · ' + (own || 'Orbit.png');
  }
  if (detached(n, g)) return 'Not connected · drag from a card to connect';
  if (n.type === 'gate') return n.rule === 'type' ? mediaLabels[n.media!] + '?' : rules[n.rule!] + (n.rule === 'width' ? n.limit : '');
  const t = trace(n);
  const lane = find(g, n.parent)?.type === 'gate' ? (n.lane === 'else' ? 'ELSE · ' : 'IF · ') : '';
  if (t.kind === 'skipped') return lane + 'Skipped · ' + t.reason;
  if (t.kind === 'wait') return lane + t.text;
  if (t.kind === 'file') return lane + (n.type === 'archive' || n.type === 'video' || n.type === 'audio' ? t.name : t.note || t.name);
  const size = dimensions(t);
  return lane + size + (n.type === 'size' ? ' · ' + n.fit : n.type === 'out' ? ' · ' + n.fmt!.toUpperCase() + (n.fmt === 'png' || n.fmt === 'gif' ? '' : ' ' + n.q + '%') : ' px');
}

/** A theme color from shared/base.css, read when a tile is painted (the theme can change at any time). */
const themed = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

/** A placeholder for files that are not images: a format name and a line of text, in the theme's colors. */
function tile(el: HTMLCanvasElement, big: string, small: string, color: string, dim = false) {
  const w = 360, h = 200;
  el.width = w;
  el.height = h;
  const c = el.getContext('2d')!;
  c.fillStyle = themed('--sunken');
  c.fillRect(0, 0, w, h);
  c.globalAlpha = dim ? 0.55 : 1;
  c.textAlign = 'center';
  c.fillStyle = color;
  c.font = '500 30px ' + themed('--serif');
  c.fillText(big, w / 2, 96);
  c.font = '14px ' + themed('--mono');
  c.fillStyle = themed('--muted');
  c.fillText(small.length > 36 ? small.slice(0, 34) + '…' : small, w / 2, 130);
  c.globalAlpha = 1;
}

/** Paint what node n produces. `live` replaces the node's settings while a slider moves. */
export function thumbnail(el: HTMLCanvasElement, n: GraphNode, limit: number, live?: Partial<GraphNode>) {
  const t = trace(n, live);
  const color = kinds[n.type].color;
  if (t.kind === 'image') {
    const v = live ? { ...n, ...live } : n;
    paint(el, execute(t.base, imageRun(t.steps), v.type === 'out' ? v.fmt : null, limit));
    return;
  }
  if (t.kind === 'skipped') return tile(el, 'Skipped', t.reason, themed('--faint'), true);
  if (t.kind === 'wait') return tile(el, '…', t.text, themed('--faint'), true);
  const label = t.media === 'file' ? (ext(t.name) || 'FILE').toUpperCase() : t.media === 'image' ? 'IMAGE' : (ext(t.name) || t.media).toUpperCase();
  tile(el, label, t.name, color);
}

/** The image that reaches node n, before its own step: drawn at preview size, with its true size. */
export function input(n: GraphNode, live?: Partial<GraphNode>): { canvas: HTMLCanvasElement; width: number; height: number } | null {
  const t = trace(n, live);
  if (t.kind !== 'image') return null;
  const steps = imageRun(t.steps.filter((v) => v.id !== n.id));
  return { canvas: execute(t.base, steps, null, 512), ...sizeAfter(t.base, steps) };
}

/** Whether the inspected node has an image to compare with its source. */
export const comparable = (n: GraphNode) => trace(n).kind === 'image';
