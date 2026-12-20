/**
 * Previews before running: what a quick action will do to the shown file, worked out from the
 * action's own workflow, so the preview and the server follow the same steps.
 *
 * Images are drawn in the browser (render/canvas.ts matches the server). Hand adjustments
 * (turn, mirror, light and color) become image steps in front of the action's own.
 */
import { defaults } from '../graph/catalog';
import { imageStep } from '../graph/model';
import type { Graph, GraphNode, ImageJobStep, NodeType } from '../graph/types';
import type { Box } from '../render/crop';

/** Changes made by hand before the action, the same for every image. */
export interface Adjust {
  /** Quarter turns clockwise, 0 to 3. */
  turn: number;
  flip: boolean;
  bright: number;
  contrast: number;
  sat: number;
  /** Percent of the image as it comes in, before turning; null keeps all of it. */
  crop: Box | null;
  /** The aspect the crop box keeps while it is dragged; null is free. */
  ratio: string | null;
}
export const noAdjust: Adjust = { turn: 0, flip: false, bright: 100, contrast: 100, sat: 100, crop: null, ratio: null };
export const wholeImage = (b: Box | null) => !b || (b.left === 0 && b.top === 0 && b.w === 100 && b.h === 100);
export const adjusted = (a: Adjust) =>
  a.turn % 4 !== 0 || a.flip || a.bright !== 100 || a.contrast !== 100 || a.sat !== 100 || !wholeImage(a.crop);

/** The adjustments as workflow steps, in a fixed order. */
export function adjustSteps(a: Adjust): [NodeType, Partial<GraphNode>][] {
  const out: [NodeType, Partial<GraphNode>][] = [];
  if (!wholeImage(a.crop)) out.push(['crop', { ...a.crop! }]);
  for (let i = 0; i < ((a.turn % 4) + 4) % 4; i++) out.push(['turn', {}]);
  if (a.flip) out.push(['flip', {}]);
  if (a.bright !== 100) out.push(['bright', { amount: a.bright }]);
  if (a.contrast !== 100) out.push(['contrast', { amount: a.contrast }]);
  if (a.sat !== 100) out.push(['sat', { amount: a.sat }]);
  return out;
}

/** The graph with these steps put right after its source, before everything else. */
export function withSteps(graph: Graph, steps: [NodeType, Partial<GraphNode>][]): Graph {
  if (!steps.length) return graph;
  let id = Math.max(...graph.nodes.map((n) => n.id)) + 1;
  const added: GraphNode[] = [];
  let parent = 0;
  for (const [type, params] of steps) {
    added.push({ id, type, parent, x: 0, y: 0, ...defaults(type), ...params });
    parent = id++;
  }
  const moved = graph.nodes.map((n) => (n.type !== 'src' && n.parent === 0 ? { ...n, parent } : n));
  return { ...graph, nodes: [moved[0], ...added, ...moved.slice(1)] };
}

export interface ImagePlan {
  steps: ImageJobStep[];
  /** The format the image is saved in; null keeps its own. */
  fmt: string | null;
  q: number;
  /** Steps that change how the image looks (a format change alone does not). */
  visible: boolean;
}

/**
 * The image steps and encoding of a chain from its source, when everything it does to an image
 * can be drawn in the browser; null when a step happens only on the server (PDF, faces, OCR…).
 */
export function imagePlan(graph: Graph): ImagePlan | null {
  const steps: ImageJobStep[] = [];
  let node = graph.nodes.find((n) => n.type !== 'src' && n.parent === 0);
  while (node) {
    if (imageStep(node.type)) steps.push(node as unknown as ImageJobStep);
    else if (node.type === 'out') return { steps, fmt: node.fmt!, q: node.q ?? 85, visible: steps.length > 0 };
    else if (node.type === 'archive') return { steps, fmt: null, q: 92, visible: steps.length > 0 };
    else if (!['sort', 'rename', 'filter', 'strip'].includes(node.type)) return null;
    const id = node.id;
    node = graph.nodes.find((n) => n.parent === id);
  }
  return null;
}

/** Browser encoders: what canvas.toBlob can make, to estimate the size of a result. */
export const encodable: Record<string, string> = { jpeg: 'image/jpeg', jpg: 'image/jpeg', webp: 'image/webp', png: 'image/png' };

// ---------- Page lists, as the PDF pages node reads them ----------

/** "1, 3-5", "5-1" or blank for all, as 0-based page indexes; null when it cannot be read. */
export function readPages(spec: string, count: number): number[] | null {
  if (!spec.trim()) return Array.from({ length: count }, (_, i) => i);
  const out: number[] = [];
  for (const part of spec.split(',')) {
    const m = /^\s*(\d+)\s*(?:-\s*(\d+)\s*)?$/.exec(part);
    if (!m) return null;
    const a = +m[1], b = m[2] ? +m[2] : a;
    if (a < 1 || b < 1 || a > count || b > count) return null;
    if (a <= b) for (let i = a; i <= b; i++) out.push(i - 1);
    else for (let i = a; i >= b; i--) out.push(i - 1);
  }
  return out;
}

/** Page indexes back to the shortest list: runs of three or more become ranges; every page in order is blank. */
export function writePages(pages: number[], count: number): string {
  if (pages.length === count && pages.every((p, i) => p === i)) return '';
  const parts: string[] = [];
  for (let i = 0; i < pages.length;) {
    let j = i;
    const dir = pages[i + 1] - pages[i];
    if (dir === 1 || dir === -1) while (j + 1 < pages.length && pages[j + 1] - pages[j] === dir) j++;
    if (j - i >= 2) { parts.push(pages[i] + 1 + '-' + (pages[j] + 1)); i = j + 1; }
    else { parts.push(String(pages[i] + 1)); i++; }
  }
  return parts.join(',');
}
