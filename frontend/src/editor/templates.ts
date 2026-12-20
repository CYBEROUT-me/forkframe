/** Every template the editor can open: the home page starters (/#start=<id>) and the Monochrome preset. */
import { path, preset, starters, terminal } from '../graph/model';
import type { Graph, NodeType } from '../graph/types';

export interface Template { id: string; name: string; hint: string; group: string; build: () => Graph }

const groups: [string, string[]][] = [
  ['Images', ['web', 'social', 'mono']],
  ['Video & audio', ['video', 'convert', 'trim', 'audio']],
  ['PDF', ['merge', 'split', 'book', 'pages']],
  ['Documents & scans', ['office', 'table', 'text', 'scans']],
  ['Privacy', ['privacy', 'redact', 'faces']],
  ['Files', ['rename', 'extract']],
];

const extra: Record<string, Omit<Template, 'id' | 'group'>> = {
  mono: { name: 'Monochrome', hint: 'One grayscale JPEG of each image, 1200 px square.', build: () => preset('Monochrome') },
};

export const gallery: Template[] = groups.flatMap(([group, ids]) => ids.map((id) => ({ id, group, ...(extra[id] ?? starters[id]) })));
// Starters added to the model later still show up, at the end.
for (const id of Object.keys(starters)) if (!gallery.some((t) => t.id === id)) gallery.push({ id, group: 'More', ...starters[id] });

/** The node types along the longest branch, for the little chain of icons on a template card. */
export function stepsOf(g: Graph): NodeType[] {
  let best: NodeType[] = [];
  for (const out of g.nodes.filter(terminal)) {
    const types = path(out, g).map((n) => n.type);
    if (types.length > best.length) best = types;
  }
  return best;
}
