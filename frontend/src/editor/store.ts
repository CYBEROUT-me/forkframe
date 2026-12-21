/**
 * Editor state and every action that changes it.
 *
 * The graph is the saved workflow. Everything else (files, previews, selection,
 * history) lives only in this tab. Every source card has its own batch of files
 * of any type; the previews follow the file picked in each batch.
 */
import { create } from 'zustand';
import { SITE } from '../shared/site';
import { MEDIA, accepts, passes } from '../graph/catalog';
import { gallery } from './templates';
import {
  detached, eligible, find, fits, insertBranch, insertDetached, insertFlow, insertStep, unlinkNode, makeStarter, paste, preset, removeMany,
  nextId, path, removeOne, rootOf, starterFor, starters, terminal, validate,
} from '../graph/model';
import type { Graph, GraphNode, Media, NodeType } from '../graph/types';
import { demo, type Picture } from '../render/canvas';
import { request } from '../shared/api';
import { runWorkflow } from '../shared/run';
import { serverStep } from '../local/support';
import { takeHandoff } from '../shared/handoff';
import { fileMedia, previewImage } from './files';
import { sampleFor } from './samples';

/** The file shown in the previews of one source. */
export interface Item {
  file: File | null;
  name: string;
  media: Media;
  /** Decoded image (images and the sample). */
  img: Picture | null;
  /** Object URL for the player (video and audio). */
  url: string | null;
  error: string;
}

export interface Batch { files: File[]; index: number }

/** What the last export made, for the results tray. */
export interface Results {
  blob: Blob;
  name: string;
  count: number;
  /** Bytes uploaded for the run. */
  input: number;
  /** Names of the outputs in graph order: ZIP folder 1 is the first. */
  outputs: { id: number; name: string; done: number }[];
}

export interface EditorState {
  graph: Graph;
  /** The node shown in the inspector. */
  selected: number;
  /** Extra nodes picked with Shift or a box (for group, copy, delete). */
  picked: Set<number>;
  history: [string, number][];
  future: [string, number][];
  status: string;
  /** The status of an export that failed in a way worth reporting; '' otherwise. */
  failure: string;
  locked: boolean;
  /** Counts on cards after a run. */
  badges: Record<number, string>;
  /** Bumped when files or frames change so previews repaint. */
  revision: number;
  fitRequest: number;
  libraryOpen: boolean;
  guideVisible: boolean;
  guideStep: number;
  starter: string;
  /** Files per source, by slot ('' is the first source). */
  batches: Record<string, Batch>;
  items: Record<string, Item>;
  /** Video frames by slot + '#' + time. */
  frames: Map<string, ImageBitmap | string>;
  // Saved projects (cloud edition)
  projectId: string | null;
  version: number;
  baseline: string;
  saving: boolean;
  tracking: boolean;
  exportBytes: number;
  clipboard: GraphNode[] | null;
  /** A node type dragged from the library, and the card under it. */
  dragging: NodeType | null;
  dropTarget: number | null;
  results: Results | null;
  /** The overview map in the corner of the canvas. */
  minimap: boolean;
}

// A saved project: /project/<id> on a Forkframe server, /editor#project=<id> on the site (Forkframe Cloud).
const projectId = (SITE ? location.hash.match(/^#project=([a-f0-9]{32})$/) : location.pathname.match(/^\/project\/([a-f0-9]{32})$/))?.[1] ?? null;
const requested = location.hash.slice(7);
const starter = !projectId && location.hash.startsWith('#start=') && Object.hasOwn(starters, requested) ? requested : '';

function initialGraph(): [Graph, string] {
  try {
    if (starter) return [validate(makeStarter(starter)), ''];
    const stored = projectId ? null : localStorage.forkframe2 || localStorage.forkframe1;
    if (stored) return [validate(JSON.parse(stored)), ''];
  } catch {
    return [preset('Web essentials'), 'Invalid settings · using the default template'];
  }
  return [preset('Web essentials'), ''];
}

const [graph, problem] = initialGraph();
const sample = (): Item => ({ file: null, name: 'Orbit.png', media: 'image', img: demo(), url: null, error: '' });

export const useEditor = create<EditorState>()(() => ({
  graph,
  selected: starter ? 0 : graph.nodes.find(terminal)?.id ?? 0,
  picked: new Set(),
  history: [],
  future: [],
  status: problem || 'Ready · Try the sample or drop any files',
  failure: '',
  locked: false,
  badges: {},
  revision: 0,
  fitRequest: 0,
  libraryOpen: innerWidth > 840,
  guideVisible: !!starter,
  guideStep: 0,
  starter,
  batches: {},
  items: { '': sample() },
  frames: new Map(),
  projectId,
  version: 0,
  baseline: '',
  saving: false,
  tracking: false,
  exportBytes: 0,
  clipboard: null,
  dragging: null,
  dropTarget: null,
  results: null,
  minimap: false,
}));

const get = useEditor.getState;
const set = useEditor.setState;
/** Card size on the canvas. */
export const CARD = { w: 206, h: 204 };

// ---------- Small helpers ----------

export const say = (status: string) => set({ status });
export const serialize = () => JSON.stringify(get().graph);
export const node = (id: number | undefined) => find(get().graph, id);
export const selectedNode = () => node(get().selected) ?? get().graph.nodes[0];
export const fresh = () => crypto.randomUUID();
/** Batches are stored by slot: '' for the first source, the slot of others. */
export const slotOf = (n: GraphNode) => (n.id ? n.slot ?? String(n.id) : '');

/** The selection plus the inspected node. */
export function chosen(): GraphNode[] {
  const { graph: g, picked, selected } = get();
  return g.nodes.filter((n) => picked.has(n.id) || n.id === selected);
}

/** The file whose previews node n shows. */
export function itemFor(n: GraphNode): Item | null {
  return get().items[slotOf(rootOf(n, get().graph))] ?? null;
}

export const batchFor = (n: GraphNode): Batch | undefined => get().batches[slotOf(rootOf(n, get().graph))];

/** Outputs that runs reach: detached ones are skipped. */
export function outputs(): GraphNode[] {
  const g = get().graph;
  return g.nodes.filter((n) => terminal(n) && !detached(n, g));
}

/** Whether Export can run now. */
export function canExport(): boolean {
  return !get().locked && outputs().length > 0;
}

function defaultStatus(): string {
  const s = get(), outs = outputs().length;
  const files = Object.values(s.batches).reduce((sum, b) => sum + b.files.length, 0);
  if (!outs) return 'Add an output (Encode, Video, Audio or Save files) to export';
  const item = s.items[''];
  if (item?.error) return item.error;
  if (!files) return s.graph.nodes.length + ' nodes · ' + outs + ' outputs · Sample image · Drop any files';
  return files + (files === 1 ? ' file · ' : ' files · ') + outs + (outs === 1 ? ' output' : ' outputs') + ' · Processed ' + where();
}

/** Where the workflow runs: on the site in the browser unless a step needs Forkframe Cloud. */
export function where(): string {
  if (!SITE) return 'on the server';
  return serverStep(get().graph) ? 'in Forkframe Cloud' : 'in your browser';
}

/** Run after every change: keep the selection valid, store the graph and update the status. */
export function refresh(fit = false) {
  const s = get();
  if (!find(s.graph, s.selected)) set({ selected: s.graph.nodes.find(terminal)?.id ?? 0 });
  persist();
  set((t) => ({ status: defaultStatus(), revision: t.revision + 1, fitRequest: fit ? t.fitRequest + 1 : t.fitRequest }));
}

/** Keep the guest workflow for the next visit. Projects and templates are not stored here. */
export function persist() {
  const s = get();
  if (s.projectId || s.starter) return;
  try { localStorage.forkframe2 = serialize(); } catch { /* storage full or blocked */ }
}

/** Store card positions after a drag, as one undo step. */
export function moveNodes(positions: Map<number, { x: number; y: number }>) {
  if (!positions.size) return;
  remember();
  const graph = structuredClone(get().graph);
  for (const n of graph.nodes) {
    const p = positions.get(n.id);
    if (p) { n.x = Math.max(-99000, Math.min(99000, p.x)); n.y = Math.max(-99000, Math.min(99000, p.y)); }
  }
  set({ graph });
  persist();
}

export const requestFit = () => set((t) => ({ fitRequest: t.fitRequest + 1 }));

// ---------- History ----------

const HISTORY = 35;

export function remember() {
  const s = get();
  set({ history: [...s.history, [serialize(), s.selected] as [string, number]].slice(-HISTORY), future: [] });
}

/** Change a copy of the graph; keep it only if it is still valid. */
export function edit(change: (g: Graph) => number | void, fit = false, failure = 'Invalid edit · max 24 nodes, 6 outputs and 4096 px per resize') {
  const s = get(), old = serialize(), draft = structuredClone(s.graph);
  let selected = s.selected;
  try {
    const result = change(draft);
    if (typeof result === 'number') selected = result;
    validate(draft);
  } catch {
    set((t) => ({ revision: t.revision + 1 }));
    say(failure);
    return false;
  }
  const changed = old !== JSON.stringify(draft);
  set({
    graph: draft,
    selected,
    badges: {},
    ...(changed ? { history: [...s.history, [old, s.selected] as [string, number]].slice(-HISTORY), future: [] } : {}),
  });
  refresh(fit);
  return true;
}

/** Replace the whole graph (template or file), with undo. */
export function replaceGraph(next: Graph, selected?: number, record = true) {
  if (record) remember();
  set({ graph: next, selected: selected ?? next.nodes.find(terminal)?.id ?? 0, picked: new Set(), badges: {} });
  refresh(true);
}

function restore(from: 'history' | 'future') {
  const s = get();
  const stack = [...s[from]];
  const entry = stack.pop();
  if (!entry) return;
  const to = from === 'history' ? 'future' : 'history';
  set({
    [from]: stack,
    [to]: [...s[to], [serialize(), s.selected]],
    graph: JSON.parse(entry[0]),
    selected: entry[1],
    picked: new Set(),
    badges: {},
  } as Partial<EditorState>);
  refresh();
}
export const undo = () => restore('history');
export const redo = () => restore('future');

// ---------- Selection ----------

export function select(id: number) {
  set({ selected: id });
}

export function setPicked(ids: Iterable<number>) {
  set({ picked: new Set(ids) });
}

// ---------- Graph edits ----------

/**
 * Add a node at the selection. When the selected card cannot take it (a PDF step
 * after an image step), start a new branch from the source with an output.
 */
export function add(type: NodeType, copy = false) {
  set({ picked: new Set() });
  const n = selectedNode();
  if (detached(n, get().graph) && !copy && type !== 'src') {
    // A card without an input has no files to take: the new card starts detached next to it.
    return edit((d) => insertDetached(d, type, n.x, n.y + 238, fresh()));
  }
  if (type === 'src' || type === 'gate') return addFlow(type);
  if (copy && (!n.id || n.type === 'src')) return;
  const g = get().graph;
  const anchor = terminal(n) && !copy ? find(g, n.parent)! : n;
  if (copy || fits(type, anchor, g)) {
    const target = n.id;
    return edit((d) => insertStep(d, find(d, target)!, type, copy), true);
  }
  const root = rootOf(n, g).id;
  edit((d) => insertBranch(d, find(d, root)!, type), true);
  say('New branch from ' + (root ? 'this source' : 'the files') + ' · the selected card cannot take these files');
}

/**
 * A node type dropped on empty canvas at flow position (x, y). A source becomes a new source.
 * Another type joins the selected card when that card can take it, else it stays detached.
 * The card lands at the pointer either way.
 */
export function dropNode(type: NodeType, x: number, y: number) {
  set({ picked: new Set() });
  const at = { x: Math.round(x - CARD.w / 2), y: Math.round(y - CARD.h / 2) };
  const g = get().graph, n = selectedNode();
  if (type !== 'src' && type !== 'gate' && !detached(n, g)) {
    const anchor = terminal(n) ? find(g, n.parent)! : n;
    let fit = false;
    try { fit = fits(type, anchor, g); } catch { fit = false; }
    if (fit) {
      const target = n.id;
      return edit((d) => {
        const first = nextId(d);
        const id = insertStep(d, find(d, target)!, type, false);
        const v = find(d, id)!, dx = at.x - v.x, dy = at.y - v.y;
        for (const t of d.nodes) if (t.id >= first) { t.x += dx; t.y += dy; }
        return id;
      });
    }
  }
  edit((d) => insertDetached(d, type, at.x, at.y, fresh()));
}

/** Remove the link into a card with its subtree: they become detached. Undo restores it. */
export function unlink(childId: number) {
  edit((d) => { unlinkNode(find(d, childId)!); });
}

function addFlow(type: 'src' | 'gate') {
  const target = get().selected;
  edit((g) => insertFlow(g, find(g, target)!, type, fresh()), true);
}

/** Connect child to a new input. */
export function link(childId: number, parentId: number) {
  const g = get().graph, n = find(g, childId), p = find(g, parentId);
  let ok = false;
  try { ok = !!n?.id && eligible(n, p, g); } catch { ok = false; }
  if (!ok) return say('Connect an output to an input that hands on files it can take, without loops');
  set({ selected: childId });
  edit((d) => { find(d, childId)!.parent = parentId; });
}

export function removeSelected() {
  const n = selectedNode();
  if (!n.id) return;
  edit((g) => removeOne(g, find(g, n.id)!), true, 'Remove the steps after this card first · they cannot take its input');
}

export function deletePicked() {
  const list = chosen();
  if (list.length === 1 && selectedNode().type !== 'src') return removeSelected();
  const ids = new Set(list.filter((n) => n.id).map((n) => n.id));
  if (!ids.size) return;
  const g = get().graph;
  if (g.nodes.some((n) => !ids.has(n.id) && ids.has(n.parent!) && find(g, n.parent)?.type === 'src')) {
    return say('Reconnect or select this source’s children first.');
  }
  edit((d) => { removeMany(d, ids); return 0; }, true);
}

export function toggleGroup() {
  const list = chosen(), id = list.some((n) => n.group) ? null : fresh();
  const ids = new Set(list.map((n) => n.id));
  edit((g) => {
    for (const n of g.nodes) {
      if (!ids.has(n.id)) continue;
      if (id) n.group = id;
      else delete n.group;
    }
  });
  set({ picked: ids });
}

export function copySelection() {
  const list = chosen().filter((n) => n.id && n.type !== 'src');
  if (!list.length) return say('Select processing or output cards to copy.');
  set({ clipboard: structuredClone(list) });
  say(list.length + ' copied · Ctrl+V to paste');
}

export function pasteSelection() {
  const { clipboard } = get();
  if (!clipboard) return say('Copy some cards first.');
  let ids: number[] = [];
  const ok = edit((d) => { ids = paste(d, clipboard, fresh); return ids[0]; }, true, 'These cards cannot be pasted here');
  if (ok) set({ picked: new Set(ids) });
}

export function rename(name: string) {
  edit((g) => { g.name = name.trim().slice(0, 45) || 'Untitled'; });
}

export function updateNode(id: number, values: Partial<GraphNode>) {
  edit((g) => { Object.assign(find(g, id)!, values); });
}

export function applyPreset(name: string) {
  replaceGraph(preset(name));
}

/** Open a template from the gallery or the command palette, with undo. */
export function openTemplate(id: string) {
  const t = gallery.find((v) => v.id === id);
  if (!t) return;
  replaceGraph(validate(t.build()));
  say('Opened ' + t.name + ' · ' + t.hint);
}

export function openWorkflow(text: string) {
  try {
    replaceGraph(validate(JSON.parse(text)));
  } catch {
    say('Invalid workflow file');
  }
}

// ---------- Files ----------

export const UPLOAD_LIMIT = 512 * 1024 ** 2;
let token = 0;

/** Read the file a source previews: decode images, probe video and audio. */
async function load(file: File | null): Promise<Item> {
  if (!file) return sample();
  const item: Item = { file, name: file.name, media: fileMedia(file), img: null, url: null, error: '' };
  try {
    if (item.media === 'image') item.img = await previewImage(file);
    if (item.media === 'video' || item.media === 'audio') {
      // The site has no server to probe tracks: the browser's player shows what it can.
      if (!SITE) {
        const tracks = await (await request('tracks', {}, file)).json() as { video: boolean; audio: boolean };
        if (!tracks.video) item.media = 'audio';
      }
      item.url = URL.createObjectURL(file);
    }
  } catch (e) {
    item.error = 'Cannot preview ' + file.name + ' · ' + (e as Error).message;
  }
  return item;
}

function drop(item?: Item) {
  (item?.img as ImageBitmap | null)?.close?.();
  if (item?.url) URL.revokeObjectURL(item.url);
}

/** Show file i of a source's batch in the previews. */
export async function pick(slot: string, i: number) {
  const mine = ++token;
  const file = get().batches[slot]?.files[i] ?? null;
  const item = await load(file);
  if (mine !== token) return drop(item);
  drop(get().items[slot]);
  set((s) => ({
    items: { ...s.items, [slot]: item },
    batches: s.batches[slot] ? { ...s.batches, [slot]: { ...s.batches[slot], index: i } } : s.batches,
  }));
  refresh(get().guideVisible);
  if (item.error) say(item.error);
}

/** Types that reach an output from the first source. */
function usable(g: Graph): Set<Media> {
  const found = new Set<Media>();
  for (const out of g.nodes.filter((n) => terminal(n) && !detached(n, g))) {
    try { if (rootOf(out, g).id) continue; } catch { continue; }
    for (const m of MEDIA) if (reaches(g, out, m)) found.add(m);
  }
  return found;
}

/** Whether a file of type m gets through every step to output out. */
function reaches(g: Graph, out: GraphNode, m: Media): boolean {
  let types = new Set<Media>([m]);
  for (const v of path(out, g)) {
    if (v === out) return [...types].some((t) => accepts(v.type, t));
    types = passes(v.type, types);
    if (!types.size) return false;
  }
  return false;
}

/**
 * Files dropped or chosen for a source. When nothing in the workflow can take
 * them, open a template that can (Undo returns to the workflow).
 */
export async function receive(list: FileList | File[], sourceId = 0) {
  const s = get();
  if (s.locked) return;
  const files = [...list];
  const src = node(sourceId);
  if (!files.length || !src) return;
  if (files.length > 500 || files.reduce((sum, f) => sum + f.size, 0) > UPLOAD_LIMIT) {
    return say('Choose up to 500 files and 512 MiB in total');
  }
  const slot = slotOf(src);
  set((t) => ({ batches: { ...t.batches, [slot]: { files, index: 0 } } }));
  if (!sourceId) {
    const types = new Set(files.map(fileMedia));
    const fit = usable(get().graph);
    if (![...types].some((m) => fit.has(m))) {
      const id = starterFor(types);
      replaceGraph(validate(starters[id].build()));
      say('Opened ' + starters[id].name + ' for these files · Undo returns to your workflow');
    }
    if (get().guideVisible) set({ guideStep: 1, selected: get().graph.nodes.find((n) => n.id && !terminal(n))?.id ?? get().graph.nodes.find(terminal)?.id ?? 0 });
  }
  await pick(slot, 0);
  if (!get().items[slot]?.error) say(files.length + (files.length === 1 ? ' file · ' : ' files · ') + [...new Set(files.map(fileMedia))].join(', ') + ' · Ready');
}

/** The sample of the template still open, when the sample image does not suit it. */
export function templateSample(): Promise<File | null> {
  const s = get();
  return s.starter && s.graph.name === starters[s.starter].name ? sampleFor(s.starter) : Promise.resolve(null);
}

/** The guide's first step: the template's own sample as the files, or the sample image. */
export async function takeSample() {
  try {
    const file = await templateSample();
    if (file) return await receive([file]);
  } catch (e) {
    return say((e as Error).message);
  }
  showGuide(1);
}

/** Back to the sample (first source) or no files (other sources). */
export function resetSources() {
  for (const item of Object.values(get().items)) drop(item);
  for (const frame of get().frames.values()) if (typeof frame !== 'string') frame.close();
  set({ batches: {}, items: { '': sample() }, frames: new Map(), badges: {} });
  refresh();
}

/** The video frame at a time for a source's current file; fetched once, then cached. */
export function frameFor(slot: string, start: number): ImageBitmap | string | null {
  const s = get(), item = s.items[slot];
  if (!item?.file || item.media !== 'video') return null;
  const key = slot + '#' + item.name + '#' + start;
  const cached = s.frames.get(key);
  if (cached) return cached;
  // On the site a frame comes from Forkframe Cloud: it needs an account and counts its seconds.
  s.frames.set(key, 'Loading frame…');
  request('media', { fmt: 'png', start }, item.file)
    .then((r) => r.blob())
    .then((b) => createImageBitmap(b))
    .then((img) => get().frames.set(key, img))
    .catch((e: Error) => get().frames.set(key, e.message))
    .finally(() => set((t) => ({ revision: t.revision + 1 })));
  return 'Loading frame…';
}

/** Page 1 of a source's current PDF, rendered small (by the server, or on the site by the browser); fetched once, then cached. */
export function pageFor(slot: string): ImageBitmap | string | null {
  const s = get(), item = s.items[slot];
  if (!item?.file || item.media !== 'pdf') return null;
  const key = slot + '#' + item.name + '#page';
  const cached = s.frames.get(key);
  if (cached) return cached;
  s.frames.set(key, 'Loading page…');
  const form = new FormData();
  form.append('graph', JSON.stringify({
    version: 3, name: 'Page preview', nodes: [
      { id: 0, type: 'src', x: 0, y: 0 },
      { id: 1, type: 'pdfimg', parent: 0, x: 0, y: 0, dpi: 60, pages: '1' },
      { id: 2, type: 'archive', parent: 1, x: 0, y: 0 },
    ],
  }));
  form.append('files', item.file, item.name);
  const page = SITE
    ? runWorkflow(form, () => undefined, true).then((r) => r.blob)
    : fetch('/api/v2/run?single=1', { method: 'POST', body: form }).then(async (r) => {
      if (!r.ok) throw Error(((await r.json().catch(() => ({}))) as { error?: string }).error ?? 'No preview');
      return r.blob();
    });
  page.then((blob) => createImageBitmap(blob))
    .then((img) => get().frames.set(key, img))
    .catch((e: Error) => get().frames.set(key, e.message))
    .finally(() => set((t) => ({ revision: t.revision + 1 })));
  return 'Loading page…';
}

// ---------- Guide ----------

export function showGuide(step: number) {
  const g = get().graph;
  const update: Partial<EditorState> = { guideVisible: true, guideStep: step };
  if (step === 1) update.selected = g.nodes.find((n) => n.id && !terminal(n) && n.type !== 'src')?.id ?? g.nodes.find(terminal)?.id ?? 0;
  set(update);
  requestFit();
}

export function hideGuide() {
  set({ guideVisible: false });
  requestFit();
}

// ---------- Startup ----------

/** Repaint the previews when the theme changes: placeholder cards are drawn in theme colors. */
let following = false;
export function followTheme() {
  if (following) return;
  following = true;
  const repaint = () => set((t) => ({ revision: t.revision + 1 }));
  new MutationObserver(repaint).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', repaint);
}

export async function start() {
  if (!projectId && !starter && !get().history.length) {
    try {
      if (!localStorage.guideSeen) { set({ guideVisible: true }); localStorage.guideSeen = 'yes'; }
    } catch { /* storage blocked */ }
  }
  window.addEventListener('hashchange', () => location.reload());
  refresh(true);
  // Files and a workflow passed from the home page ("Open in editor").
  if (location.hash === '#handoff') {
    history.replaceState(null, '', location.pathname);
    const handoff = await takeHandoff();
    if (handoff) {
      try { replaceGraph(validate(handoff.graph), undefined, false); } catch { say('Invalid workflow from the home page'); }
      await receive(handoff.files);
    }
  }
}
