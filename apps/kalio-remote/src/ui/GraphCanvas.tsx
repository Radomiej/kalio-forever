import { useState } from 'react';
import { GitBranch, Minus, Plus } from 'lucide-react';
import type { SessionSnapshot } from '../protocol';
import { GraphUnavailable, statusLabel } from './RunDetails';

/** Pannable graph for wide screens; phones get the step list from RunDetails. */
export function GraphCanvas({ session, error }: { session: SessionSnapshot | null; error?: string }) {
  const [zoom, setZoom] = useState(1);
  const graph = session?.graph;
  if (!graph?.available || graph.nodes.length === 0) return <GraphUnavailable session={session} error={error}/>;
  const width = 700, height = Math.ceil(graph.nodes.length / 3) * 125 + 60;
  const positions = new Map(graph.nodes.map((node, index) => [node.id, { x: 120 + (index % 3) * 230, y: 40 + Math.floor(index / 3) * 125 }]));
  return <section className="graph-panel">
    <div className="graph-heading"><GitBranch size={16} aria-hidden/><strong>Execution graph</strong>
      <button className="icon-button" onClick={() => setZoom(value => Math.max(.6, value - .2))} aria-label="Zoom out"><Minus size={16}/></button>
      <button className="icon-button" onClick={() => setZoom(value => Math.min(1.8, value + .2))} aria-label="Zoom in"><Plus size={16}/></button>
    </div>
    <div className="graph-canvas" tabIndex={0} aria-label="Execution graph, scroll to pan">
      <svg width={width * zoom} height={height * zoom} viewBox={`0 0 ${width} ${height}`} role="img" aria-label="Execution graph">
        <defs><marker id="arrow" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto"><path d="M0,0 L8,4 L0,8 z" fill="var(--color-primary)"/></marker></defs>
        {graph.edges.map(edge => {
          const from = positions.get(edge.source), to = positions.get(edge.target);
          if (!from || !to) return null;
          const down = to.y > from.y;
          const path = down ? `M ${from.x} ${from.y + 56} C ${from.x} ${from.y + 90}, ${to.x} ${to.y - 34}, ${to.x} ${to.y - 2}`
            : to.x > from.x ? `M ${from.x + 90} ${from.y + 28} L ${to.x - 92} ${to.y + 28}`
              : `M ${from.x} ${from.y} C ${from.x} ${from.y - 30}, ${to.x} ${to.y + 90}, ${to.x} ${to.y + 58}`;
          return <path key={edge.id} d={path} fill="none" stroke="var(--color-primary)" strokeWidth="1.5" markerEnd="url(#arrow)"/>;
        })}
        {graph.nodes.map(node => {
          const point = positions.get(node.id)!;
          return <g key={node.id}><title>{node.label}</title>
            <rect x={point.x - 90} y={point.y} width="180" height="56" rx="8" fill="var(--color-base-100)" stroke={node.status === 'running' ? 'var(--color-info)' : 'var(--line)'} strokeWidth="1.5"/>
            <text x={point.x} y={point.y + 24} fill="var(--color-base-content)" fontSize="13" textAnchor="middle">{node.label.length > 24 ? node.label.slice(0, 23) + '…' : node.label}</text>
            <text x={point.x} y={point.y + 42} fill="var(--color-muted)" fontSize="11" textAnchor="middle">{node.type} · {statusLabel(node.status)}</text>
          </g>;
        })}
      </svg>
    </div>
  </section>;
}
