import { memo, useEffect, useRef } from 'react';
import { Handle, Position, type Node, type NodeProps } from '@xyflow/react';
import { kinds } from '../graph/catalog';
import { detached, find, terminal } from '../graph/model';
import { Icon } from '../shared/ui';
import { describe, thumbnail } from './preview';
import { useEditor } from './store';

export type CardNode = Node<{ id: number }, 'card'>;

/** One node on the canvas: title, live preview and a short description. */
export const NodeCard = memo(function NodeCard({ data, selected }: NodeProps<CardNode>) {
  const id = data.id;
  const n = useEditor((s) => find(s.graph, id));
  const graph = useEditor((s) => s.graph);
  const revision = useEditor((s) => s.revision);
  const active = useEditor((s) => s.selected === id);
  const badge = useEditor((s) => s.badges[id]);
  const target = useEditor((s) => s.dropTarget === id);
  const multi = useEditor((s) => s.picked.size > 1);
  const preview = useRef<HTMLCanvasElement>(null);
  const loose = useEditor((s) => detached(find(s.graph, id), s.graph));
  const caption = useRef<HTMLElement>(null);

  useEffect(() => {
    if (!n || !preview.current) return;
    try {
      thumbnail(preview.current, n, 240);
      caption.current!.textContent = describe(n);
    } catch {
      // The graph is being replaced; the next render paints the new one.
    }
  }, [n, graph, revision]);

  if (!n) return null;
  const groups = [...new Set(graph.nodes.map((v) => v.group).filter(Boolean))];
  const group = n.group ? 'G' + (groups.indexOf(n.group) + 1) : '';
  const classes = ['node', active && 'active', selected && multi && 'picked', n.group && 'grouped', loose && 'detached', target && 'target'].filter(Boolean).join(' ');
  return (
    <div id={'node' + id} data-id={id} className={classes} style={{ '--c': kinds[n.type].color } as React.CSSProperties}>
      <h3>
        <i><Icon type={n.type} /></i>
        <span className="title">{kinds[n.type].name}</span>
        <span className="num">{String(n.id + 1).padStart(2, '0')}</span>
        <small className="badge">{badge ?? group}</small>
      </h3>
      <section>
        <canvas ref={preview} />
        <small ref={caption} />
      </section>
      {n.type !== 'src' && <Handle type="target" position={Position.Left} className="port inlet" aria-label="Input port" />}
      {!terminal(n) && <Handle type="source" position={Position.Right} className="port outlet" aria-label="Output port" />}
    </div>
  );
});
