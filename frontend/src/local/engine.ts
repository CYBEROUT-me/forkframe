/**
 * Run a workflow in the browser, by the same rules as the server's engine (forkframe/engine.py):
 * files flow from each source down the tree, a node takes the file types it accepts and skips the
 * rest, image steps are collected and applied once when an image is saved. The result is the same
 * single file or ZIP the server would send, and the same report.
 *
 * Steps that need server tools (video, audio, OCR, office) are refused before anything runs.
 */
import shared from '../../../src/forkframe/nodes.json';
import { accepts, mediaOf } from '../graph/catalog';
import type { Graph, GraphNode, ImageJobStep, Media, NodeType } from '../graph/types';
import { readZipBlob, readZipDirectory } from '../start/zipread';
import { NameError, clean, extension, stemOf, suffix, unique } from './names';
import { JobError, Pool } from './pool';
import { StripError, stripperFor } from './strip';
import { encodePng } from './png';
import { IMAGE_STEPS, PDF_STEPS, detachedIds, serverStep } from './support';
import { writeZip } from './zipwrite';

export type Report = Record<number, { done: number; skipped: number }>;
export interface LocalResult { blob: Blob; name: string; count: number; report: Report }

const OUTPUT_LIMIT = 512 * 1024 ** 2;
const OUTPUT_COUNT = 500;
const UNPACK_LIMIT = 128 * 1024 ** 2;
const UNPACK_COUNT = 500;
const RAW: Record<string, string> = { jpg: 'jpeg', jpeg: 'jpeg', png: 'png', webp: 'webp', gif: 'gif', avif: 'avif' };
const MIME: Record<string, string> = {
  png: 'image/png', jpeg: 'image/jpeg', jpg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', avif: 'image/avif',
  pdf: 'application/pdf', zip: 'application/zip', csv: 'text/csv', tsv: 'text/tab-separated-values', json: 'application/json',
  txt: 'text/plain; charset=utf-8', md: 'text/markdown; charset=utf-8',
};

const OUTPUTS = new Set(Object.entries(shared.nodes).filter(([, spec]) => spec.produces === null).map(([t]) => t as NodeType));

/** An error the person can act on; node names the card it happened at. */
export class RunError extends Error {
  constructor(message: string, readonly node?: number) {
    super(message);
  }
}

interface Item {
  name: string;
  media: Media;
  data: Blob;
  steps: ImageJobStep[];
  dims?: [number, number];
}

function imageStep(n: GraphNode): ImageJobStep {
  const keys: Partial<Record<NodeType, (keyof GraphNode)[]>> = {
    size: ['w', 'h', 'fit'], crop: ['left', 'top', 'w', 'h'], bg: ['color'], blur: ['radius'],
    watermark: ['text', 'size', 'opacity', 'color', 'pos'], bright: ['amount'], contrast: ['amount'], sat: ['amount'], sharpen: ['amount'],
  };
  return { type: n.type, ...Object.fromEntries((keys[n.type] ?? []).map((k) => [k, n[k]])) } as ImageJobStep;
}

/** The structure checks of forkframe/graph.py validate (the editor keeps settings in range). */
function validate(g: Graph): Graph {
  if (!g || g.version !== 3 || !Array.isArray(g.nodes)) throw new RunError('Send a Forkframe workflow (version 3).');
  if (!g.nodes.length || g.nodes.length > 24) throw new RunError('Use 1 to 24 nodes.');
  const byId = new Map<number, GraphNode>();
  for (const n of g.nodes) {
    if (!(n.type in shared.nodes) || !Number.isInteger(n.id) || byId.has(n.id)) throw new RunError('Unknown node type or id.');
    byId.set(n.id, n);
  }
  if (g.nodes[0].type !== 'src' || g.nodes[0].id !== 0) throw new RunError('The first node must be source 0.');
  if (g.nodes.filter((n) => OUTPUTS.has(n.type)).length > 6) throw new RunError('Use at most six outputs.');
  for (const n of g.nodes) {
    if (n.type === 'src' || n.parent == null) continue;
    const seen = new Set<number>();
    for (let cur: GraphNode | undefined = n; cur && cur.type !== 'src' && cur.parent != null; cur = byId.get(cur.parent)) {
      const parent = byId.get(cur.parent);
      if (!parent || seen.has(cur.id)) throw new RunError('Connect every node to an input without loops.', n.id);
      if (OUTPUTS.has(parent.type)) throw new RunError('Outputs end a branch.', n.id);
      seen.add(cur.id);
    }
  }
  return g;
}

export interface RunOptions {
  progress?: (state: { node: number; files: number }) => void;
  signal?: AbortSignal;
  pool?: Pool;
}

export class Run {
  readonly graph: Graph;
  readonly report: Report;
  private outputs = new Map<number, [string, Blob][]>();
  private total = 0;
  private pool: Pool;
  private told = 0;

  constructor(graph: Graph, private sources: Map<number, File[]>, private options: RunOptions = {}) {
    validate(graph);
    const skip = detachedIds(graph);
    this.graph = { ...graph, nodes: graph.nodes.filter((n) => !skip.has(n.id)) };
    this.report = Object.fromEntries(this.graph.nodes.map((n) => [n.id, { done: 0, skipped: 0 }]));
    for (const n of this.graph.nodes) if (OUTPUTS.has(n.type)) this.outputs.set(n.id, []);
    this.pool = options.pool ?? new Pool();
    // Stopping ends the images in progress at once.
    if (!options.pool) options.signal?.addEventListener('abort', () => this.pool.close(), { once: true });
  }

  private made() {
    let n = 0;
    for (const found of this.outputs.values()) n += found.length;
    return n;
  }

  private tell(node: GraphNode, force = false) {
    if (this.options.progress && (force || performance.now() - this.told > 200)) {
      this.told = performance.now();
      this.options.progress({ node: node.id, files: this.made() });
    }
  }

  private check() {
    if (this.options.signal?.aborted) throw new RunError('Cancelled');
  }

  /** work(item) for every item, in parallel on the pool; results keep the input order. */
  private each<T>(work: (item: Item) => Promise<T>, items: Item[]): Promise<T[]> {
    return Promise.all(items.map(async (item) => {
      this.check();
      try {
        return await work(item);
      } catch (err) {
        if (err instanceof RunError) throw err;
        if (err instanceof JobError && err.user) throw new RunError(err.message);
        if (err instanceof StripError || err instanceof NameError) throw new RunError(err.message);
        throw new RunError('Cannot process ' + item.name + '.');
      }
    }));
  }

  private render(item: Item, fmt: string, q: number) {
    return this.pool.run<Blob>({ kind: 'render', data: item.data, name: item.name, steps: item.steps, fmt, q });
  }

  /** Size of an image as it was loaded (If / Else tests the original, upright). */
  private async dims(item: Item) {
    item.dims ??= await this.pool.run<[number, number]>({ kind: 'dims', data: item.data, name: item.name });
    return item.dims;
  }

  private async matches(gate: GraphNode, item: Item) {
    if (gate.rule === 'type') return item.media === gate.media;
    if (item.media !== 'image') return false;
    const [w, h] = await this.dims(item);
    return { wide: w > h, portrait: h > w, square: w === h, width: w >= (gate.limit ?? 0) }[gate.rule ?? 'wide'];
  }

  /** The file as it is now; images get their pending steps applied, in their own format where it can be written. */
  private async materialize(item: Item): Promise<[string, Blob]> {
    if (item.media !== 'image' || !item.steps.length) return [item.name, item.data];
    const ext = extension(item.name), fmt = RAW[ext] && RAW[ext] !== 'avif' ? RAW[ext] : 'png';
    const name = fmt === RAW[ext] ? item.name : (stemOf(item.name) || 'file') + '.png';
    return [name, await this.render(item, fmt, 92)];
  }

  private collect(node: GraphNode, name: string, data: Blob) {
    this.total += data.size;
    if (this.total > OUTPUT_LIMIT || this.made() >= OUTPUT_COUNT) throw new RunError('Output exceeds 500 files or 512 MiB. Split the batch.', node.id);
    this.outputs.get(node.id)!.push([name, data]);
    this.tell(node);
  }

  private async step(n: GraphNode, items: Item[]): Promise<Item[]> {
    const t = n.type;
    if (IMAGE_STEPS.has(t)) return items.map((i) => ({ ...i, steps: [...i.steps, imageStep(n)] }));
    if (t === 'gate') return items;
    if (t === 'filter') {
      const wanted = new Set((n.extensions ?? '').split(',').map((x) => x.trim().toLowerCase().replace(/^\.+/, '')).filter(Boolean));
      const query = (n.contains ?? '').toLowerCase();
      return items.filter((i) => i.name.toLowerCase().includes(query) && (!wanted.size || wanted.has(suffix(i.name).toLowerCase().slice(1))));
    }
    if (t === 'sort') {
      const key = { Name: (i: Item) => i.name.toLowerCase(), Size: (i: Item) => i.data.size, Extension: (i: Item) => suffix(i.name).toLowerCase() }[n.order ?? 'Name'];
      const order = (a: Item, b: Item) => { const x = key(a), y = key(b); return x < y ? -1 : x > y ? 1 : 0; };
      return [...items].sort(n.reverse ? (a, b) => order(b, a) : order);
    }
    if (t === 'rename') {
      return items.map((i, k) => {
        const base = (n.pattern ?? '{name}').replaceAll('{n}', String(k + 1).padStart(3, '0')).replaceAll('{name}', stemOf(i.name) || 'file');
        try {
          return { ...i, name: clean(base + suffix(i.name)) };
        } catch (err) {
          throw new RunError((err as Error).message, n.id);
        }
      });
    }
    if (t === 'unpack') return this.unpack(items);
    if (t === 'strip') {
      // Images with pending steps are saved again at the output, which drops metadata anyway.
      return this.each(async (i) => {
        if (i.steps.length) return i;
        if (extension(i.name) === 'pdf') return { ...i, data: await (await import('./pdf')).stripPdf(i.data) };
        const strip = stripperFor(extension(i.name));
        if (!strip) throw new RunError('Removing metadata from ' + (extension(i.name).toUpperCase() || 'these') + ' files needs Forkframe on your computer.', n.id);
        return { ...i, data: new Blob([strip(new Uint8Array(await i.data.arrayBuffer())) as Uint8Array<ArrayBuffer>], { type: i.data.type }) };
      }, items);
    }
    if (PDF_STEPS.has(t)) return this.pdf(n, items);
    if (t === 'out') {
      const made = await this.each((i) => this.render(i, n.fmt ?? 'png', n.q ?? 90), items);
      items.forEach((i, k) => this.collect(n, (stemOf(i.name) || 'file') + '.' + n.fmt, made[k]));
      return [];
    }
    if (t === 'archive') {
      const packed = await this.each((i) => this.materialize(i), items);
      for (const [name, data] of packed) this.collect(n, name, data);
      return [];
    }
    throw new RunError('This step needs Forkframe on your computer.', n.id);
  }

  /** The PDF steps, by forkframe/ops/files.py and docs.py; pdf.js and pdf-lib load on first use. */
  private async pdf(n: GraphNode, items: Item[]): Promise<Item[]> {
    const pdf = await import('./pdf');
    const t = n.type;
    try {
      if (t === 'topdf') {
        // Pillow saves the image as JPEG (quality 95) on white, at 144 dpi.
        return await this.each(async (i) => {
          const [name, data] = await pdf.imageToPdf(i.name, await this.render(i, 'jpeg', 95));
          return { name, media: 'pdf' as Media, data, steps: [] };
        }, items);
      }
      if (t === 'merge' || t === 'split' || t === 'shrink') {
        const made = await pdf.pdfStep(items.map((i) => [i.name, i.data]), t);
        return made.map(([name, data]) => ({ name, media: 'pdf' as Media, data, steps: [] }));
      }
      if (t === 'pages') {
        return await this.each(async (i) => {
          const [name, data] = await pdf.pdfPages(i.name, i.data, n.keep ?? '', n.rotate ?? 0);
          return { name, media: 'pdf' as Media, data, steps: [] };
        }, items);
      }
      // PDF to images: each page drawn by pdf.js, saved as PNG.
      const out: Item[] = [];
      for (const i of items) {
        this.check();
        await pdf.pageImages(i.name, i.data, n.dpi ?? 150, n.pages ?? '', async (name, img) => {
          if (out.length >= 500) throw new RunError('PDF to images is limited to 500 pages per run.', n.id);
          out.push({ name, media: 'image', data: await encodePng(img.data, img.width, img.height), steps: [], dims: [img.width, img.height] });
        });
      }
      return out;
    } catch (err) {
      if (err instanceof RunError) throw err;
      if (err instanceof pdf.PdfError || (err instanceof JobError && err.user)) throw new RunError((err as Error).message, n.id);
      throw new RunError('Cannot process this PDF.', n.id);
    }
  }

  private async unpack(items: Item[]): Promise<Item[]> {
    const out: Item[] = [];
    let used = 0;
    for (const i of items) {
      let entries;
      try {
        entries = await readZipDirectory(i.data);
      } catch {
        throw new RunError('Cannot process ' + i.name + '.');
      }
      for (const e of entries) {
        if (e.directory) continue;
        const path = e.name.replaceAll('\\', '/');
        if (path.startsWith('/') || path.split('/').includes('..') || /^[a-zA-Z]:/.test(path)) throw new RunError('Unsafe path in ZIP.');
        if (e.encrypted) throw new RunError('Password-protected archives are unsupported.');
        if (out.length >= UNPACK_COUNT || e.size > UNPACK_LIMIT - used) throw new RunError('Archive exceeds the file or size limit.');
        const data = await readZipBlob(i.data, e, UNPACK_LIMIT);
        if (!data) throw new RunError('Cannot process ' + i.name + '.');
        used += data.size;
        const name = clean(path.split('/').pop()!);
        out.push({ name, media: mediaOf(name), data, steps: [] });
      }
    }
    return out;
  }

  private children(id: number) {
    return this.graph.nodes.filter((n) => n.parent === id && n.type !== 'src');
  }

  private async flow(node: GraphNode, items: Item[]): Promise<void> {
    let lanes: { if: Item[]; else: Item[] } | null = null;
    if (node.type === 'gate') {
      const yes = await Promise.all(items.map((i) => this.matches(node, i).catch(() => {
        throw new RunError('Cannot process ' + i.name + '.', node.id);
      })));
      lanes = { if: items.filter((_, k) => yes[k]), else: items.filter((_, k) => !yes[k]) };
    }
    for (const child of this.children(node.id)) {
      this.check();
      const batch = lanes ? lanes[child.lane === 'else' ? 'else' : 'if'] : items;
      const taken = batch.filter((i) => accepts(child.type, i.media));
      const stats = this.report[child.id];
      stats.skipped += batch.length - taken.length;
      stats.done += taken.length;
      if (!taken.length) continue;
      this.tell(child, true);
      let result: Item[];
      try {
        result = await this.step(child, taken);
      } catch (err) {
        if (err instanceof RunError) throw err.node === undefined && err.message !== 'Cancelled' ? new RunError(err.message, child.id) : err;
        throw new RunError('Cannot process ' + taken[0].name + '.', child.id);
      }
      await this.flow(child, result);
    }
  }

  async start(single = false): Promise<LocalResult> {
    const blocked = serverStep(this.graph);
    if (blocked) throw new RunError('This step needs Forkframe on your computer or Forkframe Business.', blocked.id);
    try {
      for (const src of this.graph.nodes.filter((n) => n.type === 'src')) {
        const items = (this.sources.get(src.id) ?? []).map((f): Item => {
          const name = clean(f.name);
          return { name, media: mediaOf(name), data: f, steps: [] };
        });
        this.report[src.id].done = items.length;
        await this.flow(src, items);
      }
      return await this.finish(single);
    } finally {
      if (!this.options.pool) this.pool.close();
    }
  }

  private async finish(single: boolean): Promise<LocalResult> {
    const produced = this.graph.nodes.filter((n) => OUTPUTS.has(n.type)).map((n) => this.outputs.get(n.id)!);
    const count = produced.reduce((a, f) => a + f.length, 0);
    if (!count) throw new RunError('No files reached an output. Check the file types, filters and conditions.');
    if (single && count === 1) {
      const [name, data] = produced.find((f) => f.length)![0];
      const clear = clean(name);
      return { blob: new Blob([data], { type: MIME[extension(clear)] ?? 'application/octet-stream' }), name: clear, count: 1, report: this.report };
    }
    const folders = produced.filter((f) => f.length).length > 1;
    const files = produced.flatMap((found, index) => unique(found).map(([name, data]) => ({
      name: folders ? `${index + 1}/${name}` : name,
      data,
      compress: ['file', 'table', 'doc'].includes(mediaOf(name)),
    })));
    return { blob: await writeZip(files), name: 'Forkframe.zip', count, report: this.report };
  }
}
