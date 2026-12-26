export type UnknownRecord = Record<string, unknown>;
export type SessionSummary = { id: string; title: string; updatedAt?: string; active: boolean; parentSessionId?: string; project?: string; persona?: string; projectId?: string; personaId?: string };
export type Message = { id: string; role: string; content: string; createdAt?: string; turnId?: string };
export type GraphNode = { id: string; type: string; label: string; status?: string; sessionId?: string };
export type GraphEdge = { id: string; source: string; target: string; type: string };
export type Approval = { id: string; sessionId: string; toolName: string; args: Record<string, unknown>; requestedAt?: string; revision: string; argsSha256: string; status?: string; decisionAvailable?: boolean; availabilityReason?: string; kind?: string; question?: string; options?: Array<{ id: string; label: string }> };
export type Snapshot = { instance: { id: string; name: string }; sessions: SessionSummary[]; approvals: Approval[] };
export type SessionSnapshot = { sessionId: string; title: string; updatedAt?: string; active: boolean; messages: Message[]; omittedMessages?: number; graph: { nodes: GraphNode[]; edges: GraphEdge[]; available: boolean; reason?: string; runId?: string } };
export type Envelope = { v: 1; type: string; instanceId: string; sequence?: number; requestId?: string; payload?: unknown };
export function isRecord(value: unknown): value is UnknownRecord { return typeof value === 'object' && value !== null && !Array.isArray(value); }
export function parseSnapshot(value: unknown): Snapshot | null {
  if (!isRecord(value) || !isRecord(value.instance) || typeof value.instance.id !== 'string' || typeof value.instance.name !== 'string' || !Array.isArray(value.sessions) || !Array.isArray(value.approvals)) return null;
  const sessions = value.sessions.flatMap((item): SessionSummary[] => {
    if (!isRecord(item) || typeof item.id !== 'string' || typeof item.title !== 'string' || typeof item.updatedAt !== 'number' || typeof item.active !== 'boolean') return [];
    const projectId = typeof item.projectId === 'string' ? item.projectId : undefined;
    const personaId = typeof item.personaId === 'string' ? item.personaId : undefined;
    return [{ id: item.id, title: item.title, active: item.active, updatedAt: new Date(item.updatedAt).toISOString(),
      ...(typeof item.parentSessionId === 'string' ? { parentSessionId: item.parentSessionId } : {}),
      ...(projectId ? { projectId, project: projectId } : {}), ...(personaId ? { personaId, persona: personaId } : {}) }];
  });
  const approvals: Approval[] = [];
  for (const item of value.approvals) {
    if (!isRecord(item) || typeof item.id !== 'string' || typeof item.sessionId !== 'string' || typeof item.toolName !== 'string' ||
        !isRecord(item.args) || typeof item.requestedAt !== 'number' || typeof item.revision !== 'string' || typeof item.argsSha256 !== 'string') return null;
    approvals.push({ id: item.id, sessionId: item.sessionId, toolName: item.toolName, args: item.args, requestedAt: new Date(item.requestedAt).toISOString(), revision: item.revision, argsSha256: item.argsSha256, decisionAvailable: item.decisionAvailable === true, ...(typeof item.availabilityReason === 'string' ? {availabilityReason:item.availabilityReason}:{}), ...routeDecision(item) });
  }
  return { instance: { id: value.instance.id, name: value.instance.name }, sessions, approvals };
}
/** Optional route_decision fields; malformed options are dropped instead of failing the whole snapshot. */
function routeDecision(item: UnknownRecord): Pick<Approval, 'kind' | 'question' | 'options'> {
  const options = Array.isArray(item.options) ? item.options.flatMap(option => isRecord(option) && typeof option.id === 'string' && option.id
    && typeof option.label === 'string' ? [{ id: option.id, label: option.label }] : []) : [];
  return { ...(typeof item.kind === 'string' ? { kind: item.kind } : {}), ...(typeof item.question === 'string' ? { question: item.question } : {}),
    ...(options.length ? { options } : {}) };
}
export function parseSession(value: unknown): SessionSnapshot | null {
  if (!isRecord(value) || !isRecord(value.session) || typeof value.session.id !== 'string' || typeof value.session.title !== 'string' ||
      typeof value.session.updatedAt !== 'number' || typeof value.session.active !== 'boolean' || !Array.isArray(value.messages) || !isRecord(value.graph)) return null;
  const messages: Message[] = [];
  for (const m of value.messages) {
    if (!isRecord(m) || typeof m.id !== 'string' || typeof m.role !== 'string' || typeof m.content !== 'string' || typeof m.createdAt !== 'number') return null;
    messages.push({ id:m.id, role:m.role, content:m.content, createdAt:new Date(m.createdAt).toISOString(), ...(typeof m.turnId === 'string'?{turnId:m.turnId}:{}) });
  }
  const graph = value.graph;
  const summary = value.session;
  const sessionId = summary.id as string;
  const title = summary.title as string;
  const updatedAt = summary.updatedAt as number;
  const active = summary.active as boolean;
  const model: SessionSnapshot = { sessionId, title, updatedAt: new Date(updatedAt).toISOString(), active, messages, graph:{available:false,nodes:[],edges:[]},
    ...(typeof value.omittedMessages === 'number' && value.omittedMessages > 0 ? { omittedMessages: value.omittedMessages } : {}) };
  if (graph.available === false && (graph.reason === 'no_architecture_run' || graph.reason === 'projection_unavailable')) {
    model.graph.reason = graph.reason; return model;
  }
  if (graph.available !== true || typeof graph.runId !== 'string' || !isRecord(graph.projection) || !Array.isArray(graph.projection.nodes) || !Array.isArray(graph.projection.edges)) return null;
  const nodes: GraphNode[] = [];
  for (const node of graph.projection.nodes) {
    if (!isRecord(node) || typeof node.id !== 'string' || typeof node.label !== 'string' || typeof node.kind !== 'string' || typeof node.status !== 'string') return null;
    nodes.push({id:node.id,label:node.label,type:node.kind,status:node.status,...(typeof node.sessionId==='string'?{sessionId:node.sessionId}:{})});
  }
  const edges: GraphEdge[] = [];
  for (const edge of graph.projection.edges) {
    if (!isRecord(edge) || typeof edge.id !== 'string' || typeof edge.fromNodeId !== 'string' || typeof edge.toNodeId !== 'string') return null;
    edges.push({id:edge.id,source:edge.fromNodeId,target:edge.toNodeId,type:typeof edge.label==='string'?edge.label:'flow'});
  }
  model.graph={available:true,runId:graph.runId,nodes,edges}; return model;
}

export type LaunchOption = { id: string; label: string };
export type CreateOptions = {
  personas: Array<LaunchOption & { executionProfileId?: string }>; workflows: LaunchOption[]; projects: LaunchOption[];
  executionProfiles: LaunchOption[]; defaults: { personaId: string; projectId: string; executionProfileId: string | null };
};
export type CreateInput = { mode: 'chat' | 'workflow'; prompt: string; title?: string; personaId?: string; workflowId?: string; projectId?: string; executionProfileId?: string };
function options(value: unknown, withProfile = false): CreateOptions['personas'] | null {
  if (!Array.isArray(value)) return null;
  const result: CreateOptions['personas'] = [];
  for (const item of value) {
    if (!isRecord(item) || typeof item.id !== 'string' || typeof item.label !== 'string') return null;
    result.push({ id: item.id, label: item.label, ...(withProfile && typeof item.executionProfileId === 'string' ? { executionProfileId: item.executionProfileId } : {}) });
  }
  return result;
}
export function parseCreateOptions(value: unknown): CreateOptions | null {
  if (!isRecord(value) || !isRecord(value.defaults) || typeof value.defaults.personaId !== 'string' || typeof value.defaults.projectId !== 'string') return null;
  const personas = options(value.personas, true), workflows = options(value.workflows), projects = options(value.projects), executionProfiles = options(value.executionProfiles);
  if (!personas || !workflows || !projects || !executionProfiles) return null;
  const profile = value.defaults.executionProfileId;
  return { personas, workflows, projects, executionProfiles,
    defaults: { personaId: value.defaults.personaId, projectId: value.defaults.projectId, executionProfileId: typeof profile === 'string' ? profile : null } };
}
const rejectionMessages: Record<string, string> = {
  invalid_prompt: 'Write a message first.', prompt_too_long: 'The message is too long (8 KiB at most).', invalid_title: 'The title is not valid.',
  invalid_mode: 'This mode is not valid.', invalid_option: 'This choice is not valid.', invalid_session: 'This chat is not valid.',
  unknown_persona: 'This persona is no longer available. Reload the options.', unknown_workflow: 'This workflow is no longer available. Reload the options.',
  unknown_project: 'This project is no longer available. Reload the options.', unknown_profile: 'This provider or model is no longer available. Reload the options.',
  profile_required: 'Choose a provider and model.', rate_limited: 'Too many attempts. Try again in a minute.',
  session_not_found: 'This chat was not found in Kalio.', session_busy: 'This chat is busy. Try again in a moment.', instance_offline: 'Kalio is offline.',
  relay_busy: 'The relay is busy. Try again.', launch_failed: 'Kalio could not start the chat.',
  projection_failed: 'Kalio could not load this chat.', watch_limit: 'Too many devices are viewing chats on this Kalio.',
};
export function describeRejection(reason: string): string { return rejectionMessages[reason] ?? 'Kalio rejected the request: ' + reason; }
