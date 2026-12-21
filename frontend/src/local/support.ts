/** Which steps the browser runs. Kept apart from the engine so pages can check without loading it. */
import type { Graph, GraphNode, NodeType } from '../graph/types';

export const IMAGE_STEPS = new Set<NodeType>(['size', 'crop', 'turn', 'flip', 'mono', 'bright', 'contrast', 'sat', 'invert', 'bg', 'blur', 'sharpen', 'watermark']);
export const PDF_STEPS = new Set<NodeType>(['topdf', 'merge', 'split', 'shrink', 'pages', 'pdfimg']);
/** Node types the browser runs. The rest need Forkframe on a computer or the Business edition. */
export const BROWSER_NODES = new Set<NodeType>(['src', 'gate', 'out', 'archive', 'filter', 'sort', 'rename', 'unpack', 'strip', ...IMAGE_STEPS, ...PDF_STEPS]);
/** Image formats the browser saves. */
export const BROWSER_FORMATS = ['png', 'jpeg', 'webp', 'gif'];

/** Ids of the cards with no path to a source; runs skip them. */
export function detachedIds(g: Graph) {
  const byId = new Map(g.nodes.map((n) => [n.id, n]));
  const found = new Set<number>();
  for (const n of g.nodes) {
    let cur: GraphNode | undefined = n;
    const seen = new Set<number>();
    while (cur && cur.type !== 'src' && !seen.has(cur.id)) {
      seen.add(cur.id);
      if (cur.parent == null) { found.add(n.id); break; }
      cur = byId.get(cur.parent);
    }
  }
  return found;
}

export const runsInBrowser = (n: Pick<GraphNode, 'type' | 'fmt'>) =>
  BROWSER_NODES.has(n.type) && (n.type !== 'out' || BROWSER_FORMATS.includes(n.fmt ?? ''));

/** The first card the browser cannot run, among those that would run. */
export function serverStep(g: Graph): GraphNode | undefined {
  const skip = detachedIds(g);
  return g.nodes.find((n) => !skip.has(n.id) && !runsInBrowser(n));
}
