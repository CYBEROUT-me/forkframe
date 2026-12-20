/**
 * Pure graph logic: templates, validation, type flow and edits.
 *
 * One graph takes any files. Each node takes the file types it accepts and the
 * server skips the rest (src/forkframe/nodes.json, forkframe/graph.py).
 * Edit functions change the graph they receive. The editor runs them on a copy,
 * validates the result and keeps the original if anything is wrong.
 */
import { MEDIA, accepts, defaults, fileDefs, kinds, marks, mediaSettings, passes, tuned } from './catalog';
import type { FileStep, Graph, GraphNode, Media, NodeType } from './types';

export const LIMITS = { nodes: 24, outputs: 6, name: 45 };
/** Aspect ratios offered for Resize (Free is no ratio). */
export const RATIOS = ['1:1', '4:5', '3:4', '2:3', '3:2', '4:3', '16:9', '9:16', '21:9'] as const;
const STEP_X = 278;

// ---------- Node kinds ----------

export const OUTPUTS: readonly NodeType[] = ['out', 'video', 'audio', 'archive'];
export const terminal = (n?: GraphNode) => !!n && OUTPUTS.includes(n.type);
export const mediaType = (t: NodeType) => t === 'frame' || t === 'video' || t === 'audio';
export const fileType = (t: NodeType): t is FileStep => Object.hasOwn(fileDefs, t);
export const isTuned = (t: NodeType) => tuned.includes(t);
export const imageStep = (t: NodeType) =>
  ['size', 'crop', 'turn', 'flip', 'mono', 'bright', 'contrast', 'sat', 'invert', 'bg', 'blur', 'sharpen', 'watermark'].includes(t);
export const printable = (t: unknown): t is string =>
  typeof t === 'string' && [...t].length >= 1 && [...t].length <= 60 && /^(?:[^\p{C}\p{Z}]| )+$/u.test(t);

export const find = (g: Graph, id: number | undefined) => g.nodes.find((n) => n.id === id);
export const nextId = (g: Graph) => Math.max(...g.nodes.map((n) => n.id)) + 1;
const children = (g: Graph, id: number) => g.nodes.filter((v) => v.parent === id && v.type !== 'src');

// ---------- Templates ----------

interface LegacyOutput { w: number; h: number; fmt: string; fit: 'contain' | 'cover'; mono: boolean; q: number }
const branch = (w: number, h: number, fmt = 'webp', fit: 'contain' | 'cover' = 'contain', mono = false): LegacyOutput =>
  ({ w, h, fmt, fit, mono, q: 85 });

export const templates: Record<string, LegacyOutput[]> = {
  'Web essentials': [branch(1600, 1200), branch(400, 400, 'jpeg', 'cover')],
  'Social pack': [branch(1080, 1350, 'jpeg', 'cover'), branch(1080, 1920, 'webp', 'cover'), branch(1080, 1080, 'png', 'cover')],
  Monochrome: [branch(1200, 1200, 'jpeg', 'cover', true)],
};

/** Convert the first saved format, a list of outputs, into a graph. */
export function migrate(s: { name: string; outputs: LegacyOutput[] }): Graph {
  const nodes: GraphNode[] = [{ id: 0, type: 'src', x: 0, y: (s.outputs.length - 1) * 119 }];
  s.outputs.forEach((r, i) => {
    let parent = 0;
    const push = (type: NodeType, x: number, params: Partial<GraphNode> = {}) => {
      const id = nodes.length;
      nodes.push({ id, parent, type, x, y: i * 238, ...params });
      parent = id;
    };
    push('size', 278, { w: r.w, h: r.h, fit: r.fit });
    if (r.mono) push('mono', 556);
    push('out', r.mono ? 834 : 556, { fmt: r.fmt, q: r.q });
  });
  return { version: 3, name: s.name, nodes };
}

export const preset = (name: string) => migrate({ name, outputs: templates[name] });

/** A chain from the source: each entry is a type or [type, settings]. */
export function chain(name: string, steps: (NodeType | [NodeType, Partial<GraphNode>])[]): Graph {
  const nodes: GraphNode[] = [{ id: 0, type: 'src', x: 0, y: 0 }];
  for (const step of steps) {
    const [type, params] = typeof step === 'string' ? [step, {}] : step;
    const id = nodes.length;
    nodes.push({ id, type, parent: id - 1, x: id * STEP_X, y: 0, ...defaults(type), ...params });
  }
  return { version: 3, name, nodes };
}

export function mediaPreset(kind: 'video' | 'audio'): Graph {
  if (kind === 'audio') return chain('Audio mix', ['audio']);
  return {
    name: 'Video assets', version: 3, nodes: [
      { id: 0, type: 'src', x: 0, y: 120 },
      { id: 1, type: 'frame', parent: 0, x: 278, y: 0, start: 0 },
      { id: 2, type: 'size', parent: 1, x: 556, y: 0, w: 1280, h: 720, fit: 'contain' },
      { id: 3, type: 'out', parent: 2, x: 834, y: 0, fmt: 'webp', q: 85 },
      { id: 4, type: 'audio', parent: 0, x: 278, y: 248, ...mediaSettings('audio') },
    ],
  };
}

/** Workflows opened from the home page: name, first hint and how to build them. */
export const starters: Record<string, { name: string; hint: string; build: () => Graph }> = {
  social: { name: 'Social pack', hint: 'Choose up to 100 images or use the sample.', build: () => preset('Social pack') },
  web: { name: 'Web essentials', hint: 'Try the sample or choose images for your website.', build: () => preset('Web essentials') },
  video: { name: 'Video assets', hint: 'Choose a video to extract a cover and any available audio.', build: () => mediaPreset('video') },
  audio: { name: 'Audio mix', hint: 'Choose an audio or video file to create an MP3.', build: () => mediaPreset('audio') },
  convert: { name: 'Convert video', hint: 'Choose videos to convert to MP4.', build: () => chain('Convert video', ['video']) },
  trim: { name: 'Trim a clip', hint: 'Choose a video, then set the start and end on the output.', build: () => chain('Trim a clip', [['video', { end: 10 }]]) },
  merge: { name: 'Merge documents', hint: 'Choose two or more PDFs. Pages follow filename order.', build: () => chain('Merge documents', ['sort', 'merge', 'archive']) },
  split: { name: 'Split a PDF', hint: 'Choose a PDF. Each page becomes a numbered file.', build: () => chain('Split a PDF', ['split', 'archive']) },
  book: { name: 'Photo booklet', hint: 'Choose JPEG, PNG, WebP, GIF, AVIF or HEIC images. Pages follow filename order.', build: () => chain('Photo booklet', ['sort', 'topdf', 'merge', 'archive']) },
  rename: { name: 'Rename a batch', hint: 'Choose any files to number them in filename order.', build: () => chain('Rename a batch', ['sort', 'rename', 'archive']) },
  extract: { name: 'Extract a ZIP', hint: 'Choose a ZIP. Folder names will be removed.', build: () => chain('Extract a ZIP', ['unpack', 'archive']) },
  privacy: { name: 'Remove metadata', hint: 'Choose photos, PDFs or Office files to remove location, camera and author details.', build: () => chain('Remove metadata', ['strip', 'archive']) },
  pages: { name: 'PDF to images', hint: 'Choose PDFs to save every page as a JPEG.', build: () => chain('PDF to images', ['pdfimg', ['out', { fmt: 'jpeg', q: 90 }]]) },
  table: { name: 'Convert tables', hint: 'Choose CSV, XLSX or JSON files to convert.', build: () => chain('Convert tables', ['table', 'archive']) },
  text: { name: 'Extract text', hint: 'Choose PDF or Word files to get their text.', build: () => chain('Extract text', ['text', 'archive']) },
  scans: { name: 'Searchable scans', hint: 'Choose scans or photos of documents. Set the language on Recognize text.', build: () => chain('Searchable scans', ['ocr', 'archive']) },
  redact: { name: 'Redact personal data', hint: 'Choose PDFs or scans. Add names or words to hide on Redact.', build: () => chain('Redact personal data', ['redact', 'archive']) },
  faces: { name: 'Hide faces', hint: 'Choose photos to blur the faces in them.', build: () => chain('Hide faces', ['faces', 'archive']) },
  office: { name: 'Office to PDF', hint: 'Choose Word, Excel, PowerPoint or OpenDocument files.', build: () => chain('Office to PDF', ['docpdf', 'archive']) },
};

export const makeStarter = (id: string) => starters[id].build();

/** A template that can use these file types, for files the current graph cannot take. */
export function starterFor(types: Set<Media>): string {
  if (types.has('image')) return 'web';
  if (types.has('video')) return 'video';
  if (types.has('audio')) return 'audio';
  if (types.has('pdf')) return 'merge';
  if (types.has('table')) return 'table';
  if (types.has('office')) return 'office';
  if (types.has('doc')) return 'text';
  if (types.has('zip')) return 'extract';
  return 'rename';
}

// ---------- Structure ----------

/**
 * Whether n is cut off from every source: a step without an input, or below one.
 * Detached cards are kept in the file but skipped by runs.
 */
export function detached(n: GraphNode | undefined, g: Graph): boolean {
  const seen = new Set<GraphNode>();
  while (n && n.type !== 'src') {
    if (n.parent == null) return true;
    if (seen.has(n)) return false;
    seen.add(n);
    n = find(g, n.parent);
    if (terminal(n)) return false;
  }
  return false;
}

/** The chain of nodes from the source (excluded) down to n (included). */
export function path(n: GraphNode | undefined, g: Graph): GraphNode[] {
  const list: GraphNode[] = [];
  while (n?.type !== 'src') {
    if (!n || list.includes(n)) throw Error('Invalid connection');
    list.unshift(n);
    n = find(g, n.parent);
    if (terminal(n)) throw Error('Outputs end a branch');
  }
  return list;
}

/** The source of n. A detached card has none; the first source stands in. */
export function rootOf(n: GraphNode, g: Graph): GraphNode {
  if (n.type === 'src' || detached(n, g)) return n.type === 'src' ? n : g.nodes[0];
  return find(g, path(n, g)[0].parent)!;
}

/** File types that leave node n. */
export function flowOut(n: GraphNode, g: Graph): Set<Media> {
  let types = new Set(MEDIA);
  for (const v of path(n, g)) types = passes(v.type, types);
  return types;
}

/** File types that reach node n. */
export const flowIn = (n: GraphNode, g: Graph): Set<Media> =>
  n.type === 'src' ? new Set(MEDIA) : flowOut(find(g, n.parent)!, g);

/** Whether a node of this type can take something node p hands on. */
export function fits(type: NodeType, p: GraphNode, g: Graph): boolean {
  if (terminal(p)) return false;
  return [...flowOut(p, g)].some((m) => accepts(type, m));
}

/** Whether n may take p as its input. */
export function eligible(n: GraphNode, p: GraphNode | undefined, g: Graph): boolean {
  return n.type !== 'src' && !!p && p !== n && !path(p, g).includes(n) && fits(n.type, p, g);
}

export function label(n: GraphNode, _g?: Graph): string {
  return kinds[n.type].name + ' · ' + String(n.id + 1).padStart(2, '0');
}

// ---------- Validation ----------

const int = (v: unknown, lo: number, hi: number) => Number.isInteger(v) && (v as number) >= lo && (v as number) <= hi;
const num = (v: unknown, lo: number, hi: number) => typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi;
const hex = (v: unknown) => typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v);
const text = (v: unknown, max: number) => typeof v === 'string' && v.length <= max;

/** The same checks as forkframe/graph.py, for settings of one node. */
/** Page lists for PDF to images and PDF pages: empty for all, or 1, 3-5 (PDF pages also reads 5-1 backwards). */
export const PAGES = /^\s*(\d+(\s*-\s*\d+)?(\s*,\s*\d+(\s*-\s*\d+)?)*)?\s*$/;

/** Crop: left, top, w and h in percent; at least 1 % wide and high, inside the image (as forkframe/graph.py). */
export const cropOk = (n: Partial<GraphNode>) => num(n.left, 0, 100) && num(n.top, 0, 100) && num(n.w, 1, 100) && num(n.h, 1, 100)
  && n.left! + n.w! <= 100 + 1e-9 && n.top! + n.h! <= 100 + 1e-9;

const lang = (v: unknown) => typeof v === 'string' && /^[a-z]{3}(_[a-z]+)?(\+[a-z]{3}(_[a-z]+)?){0,3}$/.test(v);

function settingsOk(n: GraphNode): boolean {
  const t = n.type;
  if (n.ratio !== undefined && !(RATIOS as readonly unknown[]).includes(n.ratio)) return false;
  if (isTuned(t)) return int(n.amount, 0, 200);
  if (t === 'blur') return int(n.radius, 1, 100);
  if (t === 'bg') return hex(n.color);
  if (t === 'watermark') return printable(n.text) && !!n.text!.trim() && int(n.size, 1, 50) && int(n.opacity, 0, 100) && hex(n.color) && (marks as readonly string[]).includes(n.pos!);
  if (t === 'crop') return cropOk(n);
  if (t === 'size') return int(n.w, 1, 4096) && int(n.h, 1, 4096) && (n.fit === 'contain' || n.fit === 'cover');
  if (t === 'out') return ['png', 'jpeg', 'webp', 'gif', 'avif'].includes(n.fmt!) && int(n.q, 1, 100);
  if (t === 'gate') {
    if (!['wide', 'portrait', 'square', 'width', 'type'].includes(n.rule!)) return false;
    return n.rule === 'type' ? MEDIA.includes(n.media!) : int(n.limit, 1, 50000);
  }
  if (t === 'frame') return num(n.start, 0, 86400);
  if (t === 'video' || t === 'audio') {
    return (t === 'video' ? ['mp4', 'webm', 'gif'] : ['mp3', 'wav', 'm4a']).includes(n.fmt!)
      && num(n.start, 0, 86400) && num(n.end, 0, 86400) && (n.end === 0 || n.end! > n.start!)
      && int(n.width, 0, 3840) && n.width! % 2 === 0 && int(n.volume, 0, 200) && int(n.crf, 16, 38)
      && typeof n.mute === 'boolean' && typeof n.normalize === 'boolean';
  }
  if (t === 'filter') return text(n.extensions, 100) && text(n.contains, 100);
  if (t === 'sort') return ['Name', 'Size', 'Extension'].includes(n.order!) && typeof n.reverse === 'boolean';
  if (t === 'rename') return text(n.pattern, 100) && !!n.pattern!.trim();
  if (t === 'pdfimg') return int(n.dpi, 36, 300) && text(n.pages, 100) && PAGES.test(n.pages!);
  if (t === 'pages') return text(n.keep, 100) && PAGES.test(n.keep!) && [0, 90, 180, 270].includes(n.rotate!);
  if (t === 'table') return ['csv', 'xlsx', 'json'].includes(n.fmt!);
  if (t === 'ocr') return lang(n.lang);
  if (t === 'redact') {
    const flags = [n.emails, n.phones, n.cards];
    return flags.every((f) => typeof f === 'boolean') && text(n.words, 300) && lang(n.lang)
      && (flags.some(Boolean) || n.words!.replace(/[ ,]/g, '') !== '');
  }
  if (t === 'faces') return ['blur', 'pixel', 'box'].includes(n.style!);
  if (t === 'docpdf') return typeof n.pdfa === 'boolean';
  return true;
}

/** Check a graph from a file, storage or an edit. Returns it (migrated) or throws. */
export function validate(input: unknown): Graph {
  let s = input as Graph & { outputs?: LegacyOutput[]; kind?: string; version: number };
  if (Array.isArray(s?.outputs) && s.outputs.length > 0 && s.outputs.length <= 6) s = migrate(s as never) as typeof s;
  if ((s as { version?: unknown } | null)?.version === 2) {
    s = { ...s, version: 3 };
    delete s.kind;
  }
  const ok = (b: unknown) => { if (!b) throw Error('Invalid graph'); };
  ok(s && s.version === 3 && typeof s.name === 'string' && s.name.length <= LIMITS.name && Array.isArray(s.nodes) && s.nodes.length <= LIMITS.nodes);
  ok(s.nodes[0]?.id === 0 && s.nodes[0].type === 'src' && new Set(s.nodes.map((n) => n.id)).size === s.nodes.length);
  ok(s.nodes.filter(terminal).length <= LIMITS.outputs);
  for (const n of s.nodes) {
    ok(n && Number.isSafeInteger(n.id) && n.id >= 0 && n.id < 1e9 && typeof n.type === 'string' && Object.hasOwn(kinds, n.type));
    ok([n.x, n.y].every((v) => Number.isFinite(v) && Math.abs(v) < 100000));
    if (n.group !== undefined) ok(typeof n.group === 'string');
    if (n.lane !== undefined) ok(n.lane === 'if' || n.lane === 'else');
    if (n.type === 'src') {
      ok(n.parent === undefined && (!n.id || (typeof n.slot === 'string' && n.slot.length <= 64)));
      continue;
    }
    ok(settingsOk(n));
    if (detached(n, s)) continue;
    path(n, s);
    ok([...flowIn(n, s)].some((m) => accepts(n.type, m)));
  }
  return s;
}

// ---------- Layout ----------

/** Lay out every source tree left to right, If before Else. */
export function arrange(g: Graph) {
  let row = 0;
  const place = (n: GraphNode, depth: number) => {
    const kids = children(g, n.id).sort((a, b) => Number(a.lane === 'else') - Number(b.lane === 'else'));
    n.x = depth * 285;
    if (!kids.length) { n.y = row++ * 260; return; }
    kids.forEach((k) => place(k, depth + 1));
    n.y = (kids[0].y + kids.at(-1)!.y) / 2;
  };
  g.nodes.filter((n) => n.type === 'src').forEach((n) => place(n, 0));
}

function settle(g: Graph, v: GraphNode, dx: number, dy: number, step: number) {
  while (g.nodes.some((t) => Math.abs(t.x - v.x) < dx && Math.abs(t.y - v.y) < dy)) v.y += step;
}

// ---------- Edits ----------

/** The output that saves what a node of this type produces: Encode for images, else Save files. */
export function outputFor(types: Set<Media>): NodeType {
  return types.size === 1 && types.has('image') ? 'out' : 'archive';
}

/**
 * Add a step at n: before an output, or after a step (its children move behind the new
 * step when they can take what it produces). With copy, duplicate n as a sibling branch.
 * Throws when the types do not fit. Returns the new node id.
 */
/** Whether k and every node after it still get files they can take when k moves under parent. */
function keepsWorking(k: GraphNode, parent: number, g: Graph): boolean {
  const before = k.parent;
  k.parent = parent;
  try {
    return g.nodes.every((t) => t.type === 'src' || !path(t, g).includes(k) || [...flowIn(t, g)].some((m) => accepts(t.type, m)));
  } finally {
    k.parent = before;
  }
}

export function insertStep(g: Graph, n: GraphNode, type: NodeType, copy: boolean): number {
  const before = !copy && terminal(n) && !OUTPUTS.includes(type);
  const parent = copy || terminal(n) ? find(g, n.parent)! : n;
  if (!fits(type, parent, g)) throw Error('This node cannot take these files');
  const id = nextId(g);
  const v: GraphNode = { ...(copy ? n : defaults(type)), type, id, parent: parent.id, x: parent.x + STEP_X, y: parent.y };
  delete v.group;
  if (before) {
    v.x = n.x; v.y = n.y;
    if (n.lane) v.lane = n.lane;
    g.nodes.push(v);
    n.parent = id; n.x += STEP_X;
    if (!fits(n.type, v, g)) throw Error('The output cannot take these files');
    return id;
  }
  if (!copy && !OUTPUTS.includes(type)) {
    g.nodes.push(v);
    const out = flowOut(v, g);
    const moved = children(g, n.id).filter((k) => k !== v && (n.type !== 'gate' || k.lane !== 'else')
      && [...out].some((m) => accepts(k.type, m)) && keepsWorking(k, id, g));
    for (const k of moved) {
      k.parent = id;
      if (n.type === 'gate') delete k.lane;
      for (const t of g.nodes) if (t === k || (t.type !== 'src' && path(t, g).includes(k))) t.x += STEP_X;
    }
    if (n.type === 'gate') v.lane = 'if';
    g.nodes.pop();
    if (!moved.length) {
      // Nothing after the new step takes its files: give it an output so the branch saves something.
      settle(g, v, 225, 220, 238);
      g.nodes.push(v);
      const kind = outputFor(out);
      g.nodes.push({ ...defaults(kind), type: kind, id: id + 1, parent: id, x: v.x + STEP_X, y: v.y });
      return id;
    }
  }
  settle(g, v, 225, 220, 238);
  g.nodes.push(v);
  return id;
}

/** A new branch from the source: the step and an output that saves what it makes. */
export function insertBranch(g: Graph, root: GraphNode, type: NodeType): number {
  const id = nextId(g);
  const v: GraphNode = { ...defaults(type), type, id, parent: root.id, x: root.x + STEP_X, y: root.y };
  settle(g, v, 225, 220, 238);
  g.nodes.push(v);
  if (!OUTPUTS.includes(type)) {
    const out = outputFor(flowOut(v, g));
    g.nodes.push({ ...defaults(out), type: out, id: id + 1, parent: id, x: v.x + STEP_X, y: v.y });
  }
  return id;
}

/** Add another file source with its own output, or an If / Else after the selection. */
export function insertFlow(g: Graph, selected: GraphNode, type: 'src' | 'gate', slot: string): number {
  const id = nextId(g);
  if (type === 'src') {
    g.nodes.push({ type: 'src', id, slot, x: 0, y: 0 }, { type: 'archive', parent: id, id: id + 1, x: 0, y: 0 });
  } else {
    const n = selected;
    const p = terminal(n) ? find(g, n.parent)! : n;
    const kids = terminal(n) ? [n] : children(g, p.id).filter((v) => p.type !== 'gate' || v.lane !== 'else');
    const images = flowOut(p, g);
    g.nodes.push({ type: 'gate', id, parent: p.id, x: 0, y: 0, rule: images.size === 1 && images.has('image') ? 'wide' : 'type', limit: 1080, media: 'image', lane: n.lane || 'if' });
    if (p.type !== 'gate') delete find(g, id)!.lane;
    for (const k of kids) { k.parent = id; k.lane = 'if'; }
    const out = outputFor(images);
    if (!kids.length) g.nodes.push({ ...defaults(out), type: out, id: nextId(g), parent: id, x: 0, y: 0, lane: 'if' });
    g.nodes.push({ ...defaults(out), ...(out === 'out' ? { fmt: 'jpeg' } : {}), type: out, id: nextId(g), parent: id, x: 0, y: 0, lane: 'else' });
  }
  arrange(g);
  return id;
}

/** Put a card on the canvas at x, y: a new source with an output, or a card without an input. */
export function insertDetached(g: Graph, type: NodeType, x: number, y: number, slot: string): number {
  const id = nextId(g);
  if (type === 'src') {
    g.nodes.push({ type: 'src', id, slot, x, y }, { ...defaults('archive'), type: 'archive', parent: id, id: id + 1, x: x + STEP_X, y });
    return id;
  }
  const extra = type === 'gate' ? { rule: 'type' as const, media: 'image' as const, limit: 1080 } : {};
  g.nodes.push({ ...defaults(type), ...extra, type, id, x, y });
  return id;
}

/** Cut the link into n: the card and everything after it become detached. */
export function unlinkNode(n: GraphNode) {
  delete n.parent;
  delete n.lane;
}

/** Height for a width at a ratio such as 16:9, within the 1 to 4096 px limits. */
export function heightFor(ratio: string, w: number): number {
  const [a, b] = ratio.split(':').map(Number);
  return Math.max(1, Math.min(4096, Math.round(w * b / a)));
}

export function widthFor(ratio: string, h: number): number {
  const [a, b] = ratio.split(':').map(Number);
  return Math.max(1, Math.min(4096, Math.round(h * a / b)));
}

/** Remove one node and reconnect its children to its input. Returns the input id. */
export function removeOne(g: Graph, n: GraphNode): number {
  g.nodes = g.nodes.filter((v) => v !== n);
  for (const v of g.nodes) {
    if (v.parent !== n.id) continue;
    v.parent = n.parent;
    if (n.lane) v.lane = n.lane;
    else if (find(g, n.parent)?.type !== 'gate') delete v.lane;
  }
  return n.parent!;
}

/** Remove several nodes; children reconnect to the nearest remaining input. */
export function removeMany(g: Graph, ids: Set<number>) {
  for (const n of g.nodes) while (n.parent != null && ids.has(n.parent)) n.parent = find(g, n.parent)!.parent;
  g.nodes = g.nodes.filter((n) => !ids.has(n.id));
}

/** Paste copied nodes below the graph with new ids and groups. Returns their ids. */
export function paste(g: Graph, copied: GraphNode[], fresh: () => string): number[] {
  const nodes = structuredClone(copied);
  const ids = new Map<number, number>();
  const groups = new Map<string, string>();
  const base = nextId(g);
  nodes.forEach((n, i) => ids.set(n.id, base + i));
  const dy = Math.max(...g.nodes.map((v) => v.y)) + 255 - Math.min(...nodes.map((v) => v.y));
  for (const n of nodes) {
    n.id = ids.get(n.id)!;
    if (n.parent != null) n.parent = ids.get(n.parent) ?? (find(g, n.parent) ? n.parent : 0);
    n.y += dy;
    if (n.group) {
      if (!groups.has(n.group)) groups.set(n.group, fresh());
      n.group = groups.get(n.group);
    }
  }
  g.nodes.push(...nodes);
  return nodes.map((n) => n.id);
}

/** Image steps from the source (or the last frame) to n, for previews. */
export function imageSteps(n: GraphNode, g: Graph): GraphNode[] {
  const list: GraphNode[] = [];
  for (const v of path(n, g)) {
    if (v.type === 'frame') list.length = 0;
    else if (imageStep(v.type)) list.push(v);
  }
  return list;
}
