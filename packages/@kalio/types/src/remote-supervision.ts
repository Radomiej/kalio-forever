import type { ArchitectureGraphProjection, ChatMessage, ChatSession, CreateSessionDto, ExecutionProfile, SessionRuntimeContext } from './index';

export const REMOTE_SUPERVISION_PORT = Symbol('REMOTE_SUPERVISION_PORT');
export const CHAT_REMOTE_SUPERVISION_PORT = Symbol('CHAT_REMOTE_SUPERVISION_PORT');
export const ARCHITECTURE_REMOTE_GRAPH_PORT = Symbol('ARCHITECTURE_REMOTE_GRAPH_PORT');

export interface RemoteSupervisionApproval {
  id: string; sessionId: string; toolName: string; args: Record<string, unknown>;
  requestedAt: number; revision: string; argsSha256: string;
  kind: 'tool_confirmation' | 'raapp_native' | 'tool_budget' | 'native_approval' | 'route_decision';
  decisionAvailable: boolean; availabilityReason?: 'desktop_only';
  /** route_decision only: the router's question and the options; approve with `optionId` picks one. */
  question?: string; options?: Array<{ id: string; label: string }>;
}
export interface RemoteSupervisionSessionSummary {
  id: string; title: string; updatedAt: number; active: boolean; parentSessionId?: string; projectId?: string; personaId?: string;
}
export interface RemoteSupervisionSessionSnapshot {
  session: RemoteSupervisionSessionSummary;
  messages: Array<Pick<ChatMessage, 'id' | 'sessionId' | 'role' | 'content' | 'createdAt' | 'turnId'>>;
  graph: { available: true; runId: string; projection: ArchitectureGraphProjection }
    | { available: false; reason: 'no_architecture_run' | 'projection_unavailable' };
}
export interface ChatRemoteSupervisionSession {
  session: RemoteSupervisionSessionSummary;
  messages: Array<Pick<ChatMessage, 'id' | 'sessionId' | 'role' | 'content' | 'createdAt' | 'turnId'>>;
  architectureRunIds: string[];
}
/** Id plus display label only; never prompts, credentials or paths. */
export interface RemoteLaunchOption { id: string; label: string }
export interface RemoteLaunchPersonaOption extends RemoteLaunchOption { executionProfileId?: string }
export interface RemoteSessionCreateOptions {
  personas: RemoteLaunchPersonaOption[];
  workflows: RemoteLaunchOption[];
  projects: RemoteLaunchOption[];
  /** Selectable execution profiles plus saved API providers (ids prefixed `api:`; resolved on create). */
  executionProfiles: RemoteLaunchOption[];
  defaults: { personaId: string; projectId: string; executionProfileId: string | null };
}
export interface RemoteSessionCreateInput {
  mode: 'chat' | 'workflow'; prompt: string; deviceId: string;
  personaId?: string; workflowId?: string; projectId?: string; executionProfileId?: string; title?: string;
}
export interface RemoteSessionMessageInput { sessionId: string; content: string; deviceId: string }
export type RemoteSessionCommandRejection = 'invalid_prompt' | 'prompt_too_long' | 'invalid_title' | 'invalid_session'
  | 'invalid_mode' | 'unknown_persona' | 'unknown_workflow' | 'unknown_project' | 'unknown_profile'
  | 'profile_required' | 'invalid_option' | 'instance_offline' | 'relay_busy' | 'rate_limited' | 'session_not_found' | 'session_busy' | 'launch_failed';
export type RemoteSessionCreateResult = { status: 'created'; sessionId: string }
  | { status: 'rejected'; reason: RemoteSessionCommandRejection };
export type RemoteSessionMessageResult = { status: 'accepted'; sessionId: string }
  | { status: 'rejected'; reason: RemoteSessionCommandRejection };
export interface ChatRemoteSupervisionPort {
  /** Starts a normal chat turn for an existing session; resolves once the turn is admitted, not completed. */
  submitPrompt(input: { sessionId: string; content: string }): Promise<'accepted' | 'session_not_found' | 'session_busy'>;
  snapshot(): Promise<{ sessions: RemoteSupervisionSessionSummary[]; approvals: RemoteSupervisionApproval[] }>;
  session(sessionId: string): Promise<ChatRemoteSupervisionSession | null>;
  decide(input: RemoteSupervisionDecision): Promise<RemoteSupervisionDecisionResult>;
}
export interface RemoteSupervisionSnapshot {
  instance: { id: string; name: string };
  sessions: RemoteSupervisionSessionSummary[];
  approvals: RemoteSupervisionApproval[];
}
export interface RemoteSupervisionDecision {
  approvalId: string; revision: string; argsSha256: string; decision: 'approve' | 'deny'; deviceId: string;
  /** route_decision only: the picked option (decision must be 'approve'). */
  optionId?: string;
}
export interface RemoteSupervisionDecisionResult { status: 'settled' | 'stale' | 'rejected' }
export interface RemoteSupervisionPort {
  snapshot(): Promise<RemoteSupervisionSnapshot>;
  session(sessionId: string): Promise<RemoteSupervisionSessionSnapshot | null>;
  decide(input: RemoteSupervisionDecision): Promise<RemoteSupervisionDecisionResult>;
}
export interface ArchitectureRemoteGraphPort {
  getGraph(runId: string): Promise<ArchitectureGraphProjection | null>;
}

/** Narrow ports the remote-relay launch service uses; each is implemented by a thin adapter in its owning module. */
export const REMOTE_LAUNCH_CHAT_PORT = Symbol('REMOTE_LAUNCH_CHAT_PORT');
export const REMOTE_LAUNCH_PERSONA_PORT = Symbol('REMOTE_LAUNCH_PERSONA_PORT');
export const REMOTE_LAUNCH_PROFILE_PORT = Symbol('REMOTE_LAUNCH_PROFILE_PORT');
export const REMOTE_LAUNCH_CREDENTIAL_PORT = Symbol('REMOTE_LAUNCH_CREDENTIAL_PORT');
export const REMOTE_LAUNCH_WORKFLOW_PORT = Symbol('REMOTE_LAUNCH_WORKFLOW_PORT');
export const REMOTE_LAUNCH_GOAL_FLOW_PORT = Symbol('REMOTE_LAUNCH_GOAL_FLOW_PORT');
/** Mirrors SYSTEM_PROJECT_IDS.none in the chat module ("no project"). */
export const REMOTE_LAUNCH_NO_PROJECT_ID = 'system:none';

export interface RemoteLaunchChatPort {
  listProjects(): Promise<RemoteLaunchOption[]>;
  listSessions(limit: number): Promise<ChatSession[]>;
  createSession(dto: CreateSessionDto): Promise<{ id: string }>;
  updateSession(id: string, patch: { personaId?: string; executionProfileId?: string; runtimeContext?: SessionRuntimeContext }): Promise<void>;
  /** Throws when the project does not exist or cannot be assigned. */
  assertProjectAssignable(projectId: string): Promise<{ path?: string | null }>;
}
export interface RemoteLaunchPersonaPort { list(): Promise<RemoteLaunchPersonaOption[]> }
export interface RemoteLaunchProfilePort {
  list(): Promise<ExecutionProfile[]>;
  defaultId(): Promise<string | null>;
  resolveDirect(credentialId: string, model: string): Promise<{ id: string }>;
}
export interface RemoteLaunchApiCredential { id: string; provider: string; model: string }
export interface RemoteLaunchCredentialPort {
  /** Saved credentials that have a model and are not the mock provider. */
  listApiCredentials(): Promise<RemoteLaunchApiCredential[]>;
}
export interface RemoteLaunchWorkflowPort {
  list(): Array<{ id: string; name: string }>;
  find(id: string): { id: string; name: string } | null;
  startRun(input: { schemaId: string; prompt: string; context: Record<string, unknown> }): Promise<void>;
}
export interface RemoteLaunchGoalFlowPort {
  /** Starts the goal-master delivery loop; throws when the runtime cannot start durable runs. */
  startGoalMaster(input: { goal: string; parentSessionId: string; maxSteps: number; context: Record<string, unknown> }): Promise<void>;
}
