import { Injectable, Inject, Logger, Optional } from '@nestjs/common';
import type {
  ChatSession, ExecutionProfile, RemoteLaunchOption, RemoteSessionCommandRejection, RemoteSessionCreateInput,
  RemoteSessionCreateOptions, RemoteSessionCreateResult, SessionRuntimeContext,
} from '@kalio/types';
import { CHAT_REMOTE_SUPERVISION_PORT } from '@kalio/types';
import type { ChatRemoteSupervisionPort } from '@kalio/types';
import { SessionsService } from '../chat/sessions.service';
import { ProjectsService, SYSTEM_PROJECT_IDS } from '../chat/projects.service';
import { PersonaService } from '../persona/persona.service';
import { ExecutionProfileService } from '../agent-runtime/execution-profile.service';
import { DefaultExecutionProfileService } from '../agent-runtime/default-execution-profile.service';
import { CredentialsService } from '../credentials/credentials.service';
import { ArchitectureRegistryService } from '../architecture/architecture-registry.service';
import { ArchitectureRuntimeService } from '../architecture/architecture-runtime.service';
import { AGENT_FLOW_RUNTIME, type AgentFlowRuntimePort } from '../agent-flow/agent-flow-runtime.port';

export const API_PROFILE_PREFIX = 'api:';
const GOAL_MASTER_SCHEMA_ID = 'goal-master-delivery-loop';
const DEFAULT_PERSONA_ID = 'default';
// SYNC: mirrors apps/kalio-web/src/features/architectureRunDefaults.ts (DEFAULT_ARCHITECTURE_RUN_LIMITS).
const RUN_LIMITS = { maxArchitectureSteps: 64, maxArchitectureNodeVisits: 4, maxArchitectureSubagentIterations: 30 };

/** Same filter as apps/kalio-web/src/features/chat/launch/useLaunchPersonas.ts (isUserSelectableProfile). */
function selectable(profile: ExecutionProfile): boolean {
  return profile.enabled && !(profile.kind === 'direct-llm' && profile.provider === 'mock')
    && profile.id !== 'local-direct-default' && !profile.name.toLowerCase().includes('mock');
}
/** Same label as ExecutionProfileCombobox.executionProfileLabel. */
function profileLabel(profile: ExecutionProfile): string {
  const runtime = profile.kind === 'devin-cli-print' ? 'Devin CLI (print)' : profile.kind === 'devin-cli-acp' ? 'Devin CLI'
    : profile.kind === 'devin-api' ? 'Devin Cloud' : profile.kind === 'codex-app-server' ? 'Codex'
    : profile.kind === 'claude-agent-sdk' ? 'Claude Code' : profile.provider ?? 'Direct LLM';
  const effort = profile.kind === 'codex-app-server' && profile.reasoningEffort ? ` · ${profile.reasoningEffort}` : '';
  return `${runtime} · ${profile.model}${effort}`;
}
function workflowUse(sessions: ChatSession[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const session of sessions) {
    const schemaId = session.runtimeContext?.architectureContext?.['schemaId'];
    if (!session.parentSessionId && typeof schemaId === 'string' && schemaId) counts.set(schemaId, (counts.get(schemaId) ?? 0) + 1);
  }
  return counts;
}
/** Same preview the web seeds optimistically; the web only refines it after a web-driven turn completes. */
function promptTitle(prompt: string): string {
  const preview = prompt.slice(0, 50).trim();
  return preview + (prompt.length > 50 ? '...' : '') || 'New Chat';
}
class Rejected extends Error {
  constructor(readonly reason: RemoteSessionCommandRejection) { super(reason); }
}

/**
 * Starts a session from a paired device through the same backend services the web New Chat screen
 * reaches over REST, validating every id against the current options. Content is never logged.
 */
@Injectable()
export class RemoteSessionLaunchService {
  private readonly logger = new Logger(RemoteSessionLaunchService.name);

  constructor(
    private readonly sessions: SessionsService,
    private readonly projects: ProjectsService,
    private readonly personas: PersonaService,
    private readonly profiles: ExecutionProfileService,
    private readonly defaultProfile: DefaultExecutionProfileService,
    private readonly credentials: CredentialsService,
    private readonly registry: ArchitectureRegistryService,
    private readonly architecture: ArchitectureRuntimeService,
    @Inject(CHAT_REMOTE_SUPERVISION_PORT) private readonly chat: ChatRemoteSupervisionPort,
    @Optional() @Inject(AGENT_FLOW_RUNTIME) private readonly agentFlows?: AgentFlowRuntimePort,
  ) {}

  async options(): Promise<RemoteSessionCreateOptions> {
    const [personas, projects, profiles, credentials, defaultId, sessions] = await Promise.all([
      this.personas.findAll(), this.projects.list(), this.profiles.list(), this.credentials.findAll(),
      this.defaultProfile.getId(), this.sessions.list({ limit: 500 }),
    ]);
    const usable = profiles.filter(selectable);
    const apiChoices = credentials
      .filter((credential) => credential.model && credential.provider !== 'mock')
      .filter((credential) => !usable.some((profile) => profile.kind === 'direct-llm'
        && profile.authProfileId === credential.id && profile.model === credential.model))
      .map((credential): RemoteLaunchOption => ({ id: `${API_PROFILE_PREFIX}${credential.id}`, label: `${credential.provider} · ${credential.model ?? ''}` }));
    const counts = workflowUse(sessions);
    const personaOptions = personas.length
      ? personas.map((persona) => ({ id: persona.id, label: persona.name, ...(persona.executionProfileId ? { executionProfileId: persona.executionProfileId } : {}) }))
      : [{ id: DEFAULT_PERSONA_ID, label: 'Default' }];
    const recommended = personaOptions.find((persona) => persona.id === DEFAULT_PERSONA_ID)?.executionProfileId;
    const defaultProfileId = usable.find((profile) => profile.id === defaultId)?.id
      ?? usable.find((profile) => profile.id === recommended)?.id ?? null;
    return {
      personas: personaOptions,
      workflows: this.registry.findAll().map((schema) => ({ id: schema.id, label: schema.name }))
        .sort((a, b) => (counts.get(b.id) ?? 0) - (counts.get(a.id) ?? 0)),
      projects: projects.map((project) => ({ id: project.id, label: project.name })),
      executionProfiles: [...usable.map((profile) => ({ id: profile.id, label: profileLabel(profile) })), ...apiChoices],
      defaults: { personaId: personaOptions.some((persona) => persona.id === DEFAULT_PERSONA_ID) ? DEFAULT_PERSONA_ID : personaOptions[0]?.id ?? DEFAULT_PERSONA_ID,
        projectId: SYSTEM_PROJECT_IDS.none, executionProfileId: defaultProfileId },
    };
  }

  async create(input: RemoteSessionCreateInput): Promise<RemoteSessionCreateResult> {
    try {
      const options = await this.options();
      if (input.mode !== 'chat' && input.mode !== 'workflow') throw new Rejected('invalid_mode');
      const personaId = input.personaId ?? options.defaults.personaId;
      if (!options.personas.some((persona) => persona.id === personaId)) throw new Rejected('unknown_persona');
      const projectId = input.projectId ?? options.defaults.projectId;
      if (!options.projects.some((project) => project.id === projectId) && projectId !== SYSTEM_PROJECT_IDS.none) throw new Rejected('unknown_project');
      const schema = input.mode === 'workflow' ? this.registry.findOne(input.workflowId ?? options.workflows[0]?.id ?? '') : null;
      if (input.mode === 'workflow' && (!schema || !options.workflows.some((workflow) => workflow.id === schema.id))) throw new Rejected('unknown_workflow');
      const personaProfile = options.personas.find((persona) => persona.id === personaId)?.executionProfileId;
      const profileChoice = input.executionProfileId ?? options.defaults.executionProfileId
        ?? (options.executionProfiles.some((profile) => profile.id === personaProfile) ? personaProfile : undefined);
      if (!profileChoice) throw new Rejected('profile_required');
      if (!options.executionProfiles.some((profile) => profile.id === profileChoice)) throw new Rejected('unknown_profile');
      const executionProfileId = await this.resolveProfile(profileChoice);
      const project = projectId === SYSTEM_PROJECT_IDS.none ? null : await this.projects.assertAssignable(projectId);
      const projectPath = project?.path?.trim() ?? '';
      const projectScope: Record<string, string> = projectPath ? { projectPath, executionCwd: projectPath } : {};
      const architectureContext = schema ? { schemaId: schema.id, schemaName: schema.name, displayLabel: schema.name } : undefined;

      const session = await this.sessions.create({
        personaId, title: input.title ?? promptTitle(input.prompt), projectId, projectPathOverride: projectPath || undefined,
        ...(schema ? { runtimeContext: { runtimeKind: 'chat', architectureContext: { schemaId: schema.id } } } : {}),
      });
      await this.sessions.update(session.id, { personaId, executionProfileId });
      const runtimeContext: SessionRuntimeContext = { runtimeKind: 'chat',
        ...(architectureContext || projectPath ? { architectureContext: { ...architectureContext, ...projectScope } } : {}) };
      if (runtimeContext.architectureContext) await this.sessions.update(session.id, { runtimeContext });
      if (schema) await this.startWorkflow(session.id, schema.id, input.prompt, projectScope);
      else if (await this.chat.submitPrompt({ sessionId: session.id, content: input.prompt }) !== 'accepted') throw new Rejected('launch_failed');
      this.logger.log(`Remote session created id=${session.id} mode=${input.mode}`);
      return { status: 'created', sessionId: session.id };
    } catch (error) {
      if (error instanceof Rejected) return { status: 'rejected', reason: error.reason };
      this.logger.error(`Remote session launch failed: ${error instanceof Error ? error.message : 'unknown error'}`);
      return { status: 'rejected', reason: 'launch_failed' };
    }
  }

  private async resolveProfile(choice: string): Promise<string> {
    if (!choice.startsWith(API_PROFILE_PREFIX)) return choice;
    const credentialId = choice.slice(API_PROFILE_PREFIX.length);
    const credential = (await this.credentials.findAll()).find((item) => item.id === credentialId);
    if (!credential?.model) throw new Rejected('unknown_profile');
    return (await this.profiles.resolveDirect({ credentialId, model: credential.model })).id;
  }

  private async startWorkflow(sessionId: string, schemaId: string, prompt: string, projectScope: Record<string, string>): Promise<void> {
    // SYNC: mirrors buildArchitectureRunContext / buildGoalGuardRunContext in apps/kalio-web launchContext.ts.
    const context: Record<string, unknown> = { ...RUN_LIMITS, parentSessionId: sessionId, hostSessionId: sessionId,
      historySessionId: sessionId, sessionSurface: 'host-envelope', ...projectScope };
    if (schemaId === GOAL_MASTER_SCHEMA_ID) {
      if (!this.agentFlows?.start) throw new Rejected('launch_failed');
      await this.agentFlows.start({ flowId: 'goal_guard_delivery_loop', goal: prompt, parentSessionId: sessionId,
        startMode: 'durable', returnMode: 'summary', maxSteps: RUN_LIMITS.maxArchitectureSteps,
        context: { ...context, requireGoalMasterLoopProof: true, requireImplementerWriteProof: true } });
      return;
    }
    await this.architecture.createRunAsync({ schemaId, prompt, slotOverrides: {}, executionMode: 'subagent_execution', context });
  }
}
