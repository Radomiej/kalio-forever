import type { ExecutionGraphNode } from './executionGraphModel.types';
import { ResponseModelBadges } from '../../../components/ResponseModelBadge';
import { useSessionResponseAttributions } from '../../../components/SessionResponseBadges';

/** Session (and optional turn) whose recorded replies identify the model behind a graph node. */
export function graphNodeAttributionScope(node: ExecutionGraphNode): { sessionId?: string; turnId?: string; latestOnly: boolean } {
  const payload = node.payload;
  if (payload.kind === 'turn') return { sessionId: node.sessionId, turnId: node.turnId, latestOnly: false };
  if (payload.kind === 'subagent') return { sessionId: payload.result?.childSessionId ?? node.sessionId, latestOnly: true };
  if (payload.kind === 'cli-agent') return { sessionId: payload.snapshot.childSessionId, latestOnly: true };
  if (payload.kind === 'agent-flow') return { sessionId: payload.childSessionId, latestOnly: true };
  if (payload.kind === 'architecture-run') return { sessionId: payload.route?.branchSessionId, latestOnly: true };
  return { latestOnly: true };
}

export function GraphNodeResponseBadges({ node, className, wrapperClassName }: {
  node: ExecutionGraphNode;
  className?: string;
  /** Applied to a wrapper that only exists when a recorded attribution is available. */
  wrapperClassName?: string;
}) {
  const scope = graphNodeAttributionScope(node);
  const recorded = useSessionResponseAttributions(scope.sessionId, scope.turnId);
  const own = node.payload.kind === 'final-answer' && node.payload.message?.attribution ? [node.payload.message.attribution] : [];
  const found = node.payload.kind === 'final-answer' ? own : scope.latestOnly ? recorded.slice(-1) : recorded;
  if (found.length === 0) return null;
  return <div className={wrapperClassName ?? 'flex flex-wrap gap-1'}><ResponseModelBadges attributions={found} className={className} /></div>;
}
