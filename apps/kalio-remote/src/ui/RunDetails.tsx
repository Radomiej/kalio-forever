import { ArrowRight, Check, ChevronRight, FilePen, FileText, GitBranch, Globe, MessageSquare, Terminal, TriangleAlert, Wrench, X, type LucideIcon } from 'lucide-react';
import type { Approval, SessionSnapshot } from '../protocol';
import { EmptyState } from './EmptyState';

const labels: Record<string, string> = {
  terminal_spawn: 'Run a command',
  fs_write: 'Write a file',
  fs_edit: 'Edit a file',
  fs_read: 'Read a file',
};
const icons: Array<[RegExp, LucideIcon]> = [
  [/terminal|shell|command|exec/i, Terminal], [/write|edit|delete|move/i, FilePen], [/read|list/i, FileText], [/web|http|fetch|browser/i, Globe],
];

const fields: Record<string, string> = {
  command: 'Command', cwd: 'Folder', args: 'Arguments', path: 'Path', reason: 'Reason',
  filePath: 'File', content: 'Content', status: 'Status', errorCode: 'Error code', errorMessage: 'Error',
};

export function ReadableValue({ value }: { value: unknown }) {
  if (Array.isArray(value)) {
    return value.length ? <ol>{value.map((item, index) => <li key={index}><ReadableValue value={item}/></li>)}</ol> : 'None';
  }
  if (value && typeof value === 'object') {
    return <dl>{Object.entries(value).map(([key, child]) =>
      <div key={key}><dt>{fields[key] ?? key}</dt><dd><ReadableValue value={child}/></dd></div>)}</dl>;
  }
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  return String(value ?? 'None');
}

export function ApprovalCard({ approval, disabled, pending, result, sessionTitle, onOpen, onDecide }: {
  approval: Approval; disabled: boolean; pending?: string; result?: string; sessionTitle?: string; onOpen?: () => void;
  onDecide: (choice: 'approve' | 'deny', optionId?: string) => void;
}) {
  const isRoute = approval.kind === 'route_decision' && Boolean(approval.options?.length);
  const Icon = isRoute ? GitBranch : icons.find(([pattern]) => pattern.test(approval.toolName))?.[1] ?? Wrench;
  const desktopOnly = approval.availabilityReason === 'desktop_only';
  return <article className="approval-card">
    <div className="approval-head">
      <h2><Icon size={16} aria-hidden/> {isRoute ? 'Choose the next step' : labels[approval.toolName] ?? approval.toolName}</h2>
      <span className="chip chip-warning">{result ?? (pending ? 'Sending…' : 'Waiting')}</span>
    </div>
    {sessionTitle && <button type="button" className="approval-source" onClick={onOpen}><MessageSquare size={14} aria-hidden/><span>{sessionTitle}</span></button>}
    {isRoute ? approval.question && <p className="args-box">{approval.question}</p> : <div className="args-box"><ReadableValue value={approval.args}/></div>}
    {!isRoute && <details className="approval-meta"><summary><ChevronRight size={14} aria-hidden className="disclosure"/>Technical details</summary>
      <ReadableValue value={{ Tool: approval.toolName, Chat: approval.sessionId, Version: approval.revision,
        'SHA-256': approval.argsSha256, ...(approval.requestedAt ? { Requested: new Date(approval.requestedAt).toLocaleString('en-GB') } : {}) }}/>
    </details>}
    {isRoute ? <div className="decision-actions route-actions">
      {approval.options!.map(option => <button key={option.id} type="button" className="approve-button" disabled={disabled}
        onClick={() => onDecide('approve', option.id)}>{option.label}</button>)}
    </div> : <div className="decision-actions">
      <button type="button" className="deny-button" disabled={disabled} onClick={() => onDecide('deny')}><X size={16} aria-hidden/> Reject</button>
      <button type="button" className="approve-button" disabled={disabled} onClick={() => onDecide('approve')}><Check size={16} aria-hidden/> Approve</button>
    </div>}
    {disabled && !pending && !result && <p className="disabled-reason">{desktopOnly ? 'Decide this one in Kalio on your computer.' : 'Needs a live connection and current data.'}</p>}
  </article>;
}

const statusLabels: Record<string, string> = {
  running: 'Running', waiting: 'Waiting', waiting_on_orchestrator: 'Waiting for a decision', pending: 'Waiting', queued: 'Waiting',
  done: 'Done', complete: 'Done', completed: 'Done', success: 'Done', failed: 'Failed', cancelled: 'Cancelled', skipped: 'Skipped',
};
export function statusLabel(status: string | undefined): string { return status ? statusLabels[status] ?? status : 'Unknown'; }
function statusTone(status: string | undefined): string {
  const label = statusLabel(status);
  return label === 'Running' ? 'chip-info' : label === 'Done' ? 'chip-success' : label === 'Failed' ? 'chip-error' : label.startsWith('Waiting') ? 'chip-warning' : '';
}

export function GraphUnavailable({ session, error }: { session: SessionSnapshot | null; error?: string }) {
  return <EmptyState icon={error ? TriangleAlert : GitBranch} title={error ?? (!session ? 'Loading graph…'
    : session.graph.reason === 'no_architecture_run' ? 'This chat has no execution graph.' : 'The execution graph is not available right now.')}/>;
}

export function GraphPanel({ session, error }: { session: SessionSnapshot | null; error?: string }) {
  const graph = session?.graph;
  if (!graph?.available || !graph.nodes.length) return <GraphUnavailable session={session} error={error}/>;
  const labelsById = new Map(graph.nodes.map(node => [node.id, node.label]));
  return <section className="graph-panel">
    <div className="graph-heading"><GitBranch size={16} aria-hidden/><strong>Execution graph</strong></div>
    <ol className="remote-graph-steps">{graph.nodes.map((node, index) => {
      const next = graph.edges.filter(edge => edge.source === node.id && labelsById.has(edge.target));
      return <li key={node.id}>
        <span className="node-dot">{index + 1}</span>
        <div><strong>{node.label}</strong><span className={'chip ' + statusTone(node.status)}>{statusLabel(node.status)}</span>
          {!!next.length && <ul>{next.map(edge => <li key={edge.id}><ArrowRight size={12} aria-hidden/>{labelsById.get(edge.target)}{edge.type !== 'flow' && <small> · {edge.type}</small>}</li>)}</ul>}
        </div>
      </li>;
    })}</ol>
  </section>;
}
