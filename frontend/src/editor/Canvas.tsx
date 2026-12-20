import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import {
  BaseEdge, EdgeLabelRenderer, MiniMap, ReactFlow, getBezierPath, useReactFlow, useViewport,
  type Connection, type Edge, type EdgeProps, type IsValidConnection, type NodeChangeset, type OnNodeDrag,
} from '@xyflow/react';
import { kinds } from '../graph/catalog';
import { arrange, detached, eligible, find } from '../graph/model';
import type { NodeType } from '../graph/types';
import { Icon } from '../shared/ui';
import { ui } from './icons';
import { NodeCard, type CardNode } from './NodeCard';
import {
  add, chosen, dropNode, edit, link, moveNodes, say, select, setPicked, toggleGroup, unlink, useEditor,
} from './store';

/** A link with a round × at its midpoint while the pointer is over it. Clicking cuts the link. */
function LinkEdge({ id, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, style, data }: EdgeProps<Edge<{ child: number }>>) {
  const [hover, setHover] = useState(false);
  const locked = useEditor((s) => s.locked);
  const [path, x, y] = getBezierPath({ sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition });
  return (
    <g onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)}>
      <BaseEdge id={id} path={path} style={style} interactionWidth={0} />
      <path className="link-hit" d={path} fill="none" stroke="transparent" strokeWidth={26} />
      {hover && !locked && (
        <EdgeLabelRenderer>
          <button
            className="unlink nodrag nopan"
            aria-label="Remove link"
            title="Remove link"
            style={{ transform: `translate(-50%, -50%) translate(${x}px, ${y}px)` }}
            onMouseEnter={() => setHover(true)}
            onMouseLeave={() => setHover(false)}
            onClick={(e) => { e.stopPropagation(); setHover(false); unlink(data!.child); }}
          >×</button>
        </EdgeLabelRenderer>
      )}
    </g>
  );
}

/** Fit the cards with room for the controls floating over the bottom of the canvas. */
export const FIT = { padding: { top: '44px', x: '28px', bottom: '72px' }, maxZoom: 1.14 } as const;

const nodeTypes = { card: NodeCard };
const edgeTypes = { link: LinkEdge };
const WIDTH = 206, HEIGHT = 204;
type Point = { x: number; y: number };

export interface MenuRequest { x: number; y: number }

/** The node graph: pan, zoom, select, drag, connect, drop nodes from the library. */
export function Canvas({ onMenu }: { onMenu: (at: MenuRequest) => void }) {
  const graph = useEditor((s) => s.graph);
  const picked = useEditor((s) => s.picked);
  const selected = useEditor((s) => s.selected);
  const fitRequest = useEditor((s) => s.fitRequest);
  const minimap = useEditor((s) => s.minimap);
  const rf = useReactFlow<CardNode>();
  const [moving, setMoving] = useState<Map<number, Point>>(new Map());
  const dragStart = useRef<Map<number, Point>>(new Map());
  const boxing = useRef(false);

  const nodes = useMemo<CardNode[]>(() => graph.nodes.map((n) => ({
    id: String(n.id),
    type: 'card',
    position: moving.get(n.id) ?? { x: n.x, y: n.y },
    data: { id: n.id },
    width: WIDTH,
    height: HEIGHT,
    selected: picked.has(n.id),
  })), [graph, picked, moving]);

  const edges = useMemo<Edge[]>(() => graph.nodes.filter((n) => n.type !== 'src' && n.parent != null).map((n) => {
    const p = find(graph, n.parent)!;
    // Theme colors: If and Else lanes are good and warn, the link into the selected card is the accent.
    const stroke = n.id === selected ? 'var(--accent)' : p?.type === 'gate' ? (n.lane === 'else' ? 'var(--warn)' : 'var(--good)') : 'var(--faint)';
    const opacity = detached(n, graph) ? 0.4 : 1;
    return {
      id: n.parent + '-' + n.id, type: 'link', source: String(n.parent), target: String(n.id), data: { child: n.id },
      style: { stroke, strokeWidth: 1.5, opacity }, selectable: false, focusable: false,
    };
  }), [graph, selected]);

  useEffect(() => {
    const frame = requestAnimationFrame(() => void rf.fitView({ ...FIT, duration: 0 }));
    return () => cancelAnimationFrame(frame);
  }, [fitRequest, rf]);

  // Refit when the canvas changes size (window resize, library or guide toggled).
  const surface = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let frame = 0, last = '';
    const observer = new ResizeObserver(([entry]) => {
      const size = Math.round(entry.contentRect.width) + 'x' + Math.round(entry.contentRect.height);
      if (size === last) return;
      const first = !last;
      last = size;
      if (first) return;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => void rf.fitView(FIT));
    });
    observer.observe(surface.current!);
    return () => { observer.disconnect(); cancelAnimationFrame(frame); };
  }, [rf]);

  const onNodesChange = useCallback((changes: NodeChangeset<CardNode>) => {
    if (!boxing.current) return;
    const next = new Set(useEditor.getState().picked);
    for (const change of changes.getByType('select')) {
      if (change.selected) next.add(+change.id);
      else next.delete(+change.id);
    }
    setPicked(next);
  }, []);

  const onNodeClick = useCallback((event: React.MouseEvent, card: CardNode) => {
    const id = card.data.id, s = useEditor.getState(), n = find(s.graph, id)!;
    if (event.shiftKey || event.ctrlKey || event.metaKey) {
      const focus = new Set(s.picked);
      focus.add(s.selected);
      if (focus.has(id) && focus.size > 1) focus.delete(id);
      else focus.add(id);
      setPicked(focus);
      select(focus.has(id) ? id : [...focus][0]);
      return;
    }
    const focus = s.picked.has(id) ? new Set(s.picked) : new Set<number>();
    if (n.group && !event.altKey) for (const v of s.graph.nodes) if (v.group === n.group) focus.add(v.id);
    setPicked(focus);
    select(id);
  }, []);

  /** Dragging a card moves the selection and the rest of its group. */
  const onNodeDragStart = useCallback<OnNodeDrag<CardNode>>((event, card, dragged) => {
    const s = useEditor.getState(), id = card.data.id;
    if (!s.picked.has(id)) {
      setPicked([]);
      select(id);
    }
    const ids = new Set(dragged.map((d) => d.data.id));
    const groups = new Set(event.altKey ? [] : s.graph.nodes.filter((n) => ids.has(n.id) && n.group).map((n) => n.group));
    for (const n of s.graph.nodes) if (groups.has(n.group)) ids.add(n.id);
    dragStart.current = new Map(s.graph.nodes.filter((n) => ids.has(n.id)).map((n) => [n.id, { x: n.x, y: n.y }]));
  }, []);

  const onNodeDrag = useCallback<OnNodeDrag<CardNode>>((_event, card) => {
    const origin = dragStart.current.get(card.data.id);
    if (!origin) return;
    const dx = card.position.x - origin.x, dy = card.position.y - origin.y;
    setMoving(new Map([...dragStart.current].map(([id, p]) => [id, { x: p.x + dx, y: p.y + dy }])));
  }, []);

  const onNodeDragStop = useCallback<OnNodeDrag<CardNode>>((_event, card) => {
    const origin = dragStart.current.get(card.data.id);
    const moved = origin && (Math.abs(card.position.x - origin.x) >= 1 || Math.abs(card.position.y - origin.y) >= 1);
    if (moved) {
      const dx = card.position.x - origin.x, dy = card.position.y - origin.y;
      moveNodes(new Map([...dragStart.current].map(([id, p]) => [id, { x: p.x + dx, y: p.y + dy }])));
    }
    dragStart.current = new Map();
    setMoving(new Map());
  }, []);

  const onConnect = useCallback((c: Connection) => link(+c.target, +c.source), []);
  const isValidConnection = useCallback<IsValidConnection>((c) => {
    const g = useEditor.getState().graph;
    try { return eligible(find(g, +c.target)!, find(g, +c.source), g); } catch { return false; }
  }, []);

  const cardAt = (target: EventTarget) => (target as HTMLElement).closest?.('.react-flow__node')?.getAttribute('data-id');

  const onDragOver = (e: DragEvent) => {
    const type = useEditor.getState().dragging;
    if (!type) {
      return;
    }
    e.preventDefault();
    const id = cardAt(e.target);
    e.dataTransfer.dropEffect = 'copy';
    useEditor.setState({ dropTarget: id ? +id : null });
  };

  const onDrop = (e: DragEvent) => {
    const { dragging } = useEditor.getState();
    if (!dragging) return;
    e.preventDefault();
    e.stopPropagation();
    const id = cardAt(e.target);
    useEditor.setState({ dragging: null, dropTarget: null });
    if (id) {
      select(+id);
      add(dragging as NodeType);
    } else if (!useEditor.getState().locked) {
      const at = rf.screenToFlowPosition({ x: e.clientX, y: e.clientY });
      dropNode(dragging as NodeType, at.x, at.y);
    }
  };

  const openMenu = (e: React.MouseEvent, card?: CardNode) => {
    e.preventDefault();
    const s = useEditor.getState();
    if (s.locked) return;
    if (card && !s.picked.has(card.data.id)) {
      select(card.data.id);
      setPicked([]);
    }
    onMenu({ x: e.clientX, y: e.clientY });
  };

  return (
    <div id="surface" ref={surface} onDragOver={onDragOver} onDrop={onDrop}>
      <ReactFlow<CardNode>
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        onNodesChange={onNodesChange}
        onNodeClick={onNodeClick}
        onNodeDragStart={onNodeDragStart}
        onNodeDrag={onNodeDrag}
        onNodeDragStop={onNodeDragStop}
        onConnect={onConnect}
        onConnectEnd={(_event, state) => { if (state.isValid === false) say('Connect an output to an input without creating a loop'); }}
        isValidConnection={isValidConnection}
        onPaneClick={() => setPicked([])}
        onNodeContextMenu={(e, card) => openMenu(e, card)}
        onPaneContextMenu={(e) => openMenu(e as React.MouseEvent)}
        onSelectionStart={() => { boxing.current = true; }}
        onSelectionEnd={() => { boxing.current = false; }}
        selectNodesOnDrag={false}
        selectionKeyCode="Shift"
        multiSelectionKeyCode={null}
        deleteKeyCode={null}
        minZoom={0.18}
        maxZoom={2}
        attributionPosition="bottom-right"
        fitView
        fitViewOptions={FIT}
      >
        {minimap && <MiniMap id="mini" style={{ width: 160, height: 100 }} pannable zoomable nodeBorderRadius={6}
          nodeColor={(card) => kinds[find(useEditor.getState().graph, (card as CardNode).data.id)?.type ?? 'src'].color} />}
      </ReactFlow>
      <CanvasControls />
    </div>
  );
}

/** Zoom, fit, arrange, group and the map, floating over the canvas. */
function CanvasControls() {
  const rf = useReactFlow();
  const { zoom } = useViewport();
  const picked = useEditor((s) => s.picked);
  const minimap = useEditor((s) => s.minimap);
  useEditor((s) => s.graph);
  useEditor((s) => s.selected);
  const list = chosen();
  const grouped = list.some((n) => n.group);
  return <>
    <div className="controls" role="toolbar" aria-label="Canvas">
      <button id="minus" className="icon" aria-label="Zoom out" title="Zoom out" onClick={() => void rf.zoomOut()}><Icon path={ui.minus} /></button>
      <span id="zoom" aria-live="polite">{Math.round(zoom * 100)}%</span>
      <button id="plus" className="icon" aria-label="Zoom in" title="Zoom in" onClick={() => void rf.zoomIn()}><Icon path={ui.plus} /></button>
      <span className="sep" />
      <button id="fit" className="ghost" title="Fit view · F" onClick={() => void rf.fitView(FIT)}>Fit</button>
      <button id="auto" className="ghost" title="Arrange · A" onClick={() => edit((g) => arrange(g), true)}>Arrange</button>
      <button id="group" className="ghost" title="Group the selected cards · Ctrl+G" disabled={list.length < 2 && !grouped} onClick={toggleGroup}>{grouped ? 'Ungroup' : 'Group'}</button>
      <span className="sep" />
      <button id="map" className="icon" aria-label="Overview map" title="Overview map" aria-pressed={minimap}
        onClick={() => useEditor.setState({ minimap: !minimap })}><Icon path={ui.map} /></button>
    </div>
    <span id="selection">{list.length > 1 || picked.size > 1 ? list.length + ' selected' : 'Shift + click to select more'}</span>
  </>;
}
