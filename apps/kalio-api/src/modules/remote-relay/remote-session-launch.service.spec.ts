import { describe, expect, it, vi } from 'vitest';
import { RemoteSessionLaunchService } from './remote-session-launch.service';

const profile = (id: string, over: Record<string, unknown> = {}) => ({ id, name: id, kind: 'direct-llm', provider: 'openai', model: 'm', enabled: true, ...over });
function harness(over: { agentFlows?: unknown } = {}) {
  const sessions = {
    list: vi.fn().mockResolvedValue([{ id: 'old', runtimeContext: { architectureContext: { schemaId: 'wf-b' } } }]),
    create: vi.fn().mockResolvedValue({ id: 'new-1' }), update: vi.fn().mockResolvedValue(undefined),
  };
  const projects = { list: vi.fn().mockResolvedValue([{ id: 'system:none', name: 'Bez projektu' }, { id: 'proj-1', name: 'Alpha', path: ' /tmp/alpha ' }]),
    assertAssignable: vi.fn().mockImplementation(async (id: string) => ({ id, path: '/tmp/alpha' })) };
  const personas = { findAll: vi.fn().mockResolvedValue([{ id: 'default', name: 'Default', systemPrompt: 'SECRET PROMPT' }, { id: 'p2', name: 'Coder', executionProfileId: 'prof-2' }]) };
  const profiles = { list: vi.fn().mockResolvedValue([profile('prof-1'), profile('prof-2'), profile('off', { enabled: false }), profile('local-direct-default'), profile('mock-1', { provider: 'mock' })]),
    resolveDirect: vi.fn().mockResolvedValue({ id: 'resolved-1' }) };
  const defaultProfile = { getId: vi.fn().mockResolvedValue('prof-1') };
  const credentials = { findAll: vi.fn().mockResolvedValue([{ id: 'c1', provider: 'OpenRouter', model: 'x/y' }, { id: 'c2', provider: 'mock', model: 'm' }, { id: 'c3', provider: 'p' }]) };
  const registry = { findAll: vi.fn().mockReturnValue([{ id: 'wf-a', name: 'Alpha flow' }, { id: 'wf-b', name: 'Beta flow' }, { id: 'goal-master-delivery-loop', name: 'Goal' }]),
    findOne: vi.fn().mockImplementation((id: string) => ['wf-a', 'wf-b', 'goal-master-delivery-loop'].includes(id) ? { id, name: id.toUpperCase() } : null) };
  const architecture = { createRunAsync: vi.fn().mockResolvedValue({ id: 'run-1' }) };
  const chat = { submitPrompt: vi.fn().mockResolvedValue('accepted') };
  const flows = over.agentFlows ?? { start: vi.fn().mockResolvedValue({}) };
  const service = new RemoteSessionLaunchService(sessions as never, projects as never, personas as never, profiles as never,
    defaultProfile as never, credentials as never, registry as never, architecture as never, chat as never, flows as never);
  return { service, sessions, projects, profiles, architecture, chat, flows: flows as { start: ReturnType<typeof vi.fn> } };
}
const base = { mode: 'chat' as const, prompt: 'hi', deviceId: 'dev' };

describe('RemoteSessionLaunchService.options', () => {
  it('lists id and label only, filters unusable profiles, adds saved API providers and web defaults', async () => {
    const { service } = harness();
    const options = await service.options();
    expect(JSON.stringify(options)).not.toContain('SECRET');
    expect(options.personas).toEqual([{ id: 'default', label: 'Default' }, { id: 'p2', label: 'Coder', executionProfileId: 'prof-2' }]);
    expect(options.executionProfiles.map((p) => p.id)).toEqual(['prof-1', 'prof-2', 'api:c1']);
    expect(options.executionProfiles[0]?.label).toBe('openai · m');
    expect(options.workflows.map((w) => w.id)).toEqual(['wf-b', 'wf-a', 'goal-master-delivery-loop']);
    expect(options.defaults).toEqual({ personaId: 'default', projectId: 'system:none', executionProfileId: 'prof-1' });
  });
});

describe('RemoteSessionLaunchService.create', () => {
  it('creates a chat session like the web (create, persist selection, scope) and submits the prompt', async () => {
    const { service, sessions, chat } = harness();
    await expect(service.create({ ...base, personaId: 'p2', projectId: 'proj-1', executionProfileId: 'prof-2' })).resolves.toEqual({ status: 'created', sessionId: 'new-1' });
    expect(sessions.create).toHaveBeenCalledWith({ personaId: 'p2', title: 'hi', projectId: 'proj-1', projectPathOverride: '/tmp/alpha' });
    expect(sessions.update).toHaveBeenNthCalledWith(1, 'new-1', { personaId: 'p2', executionProfileId: 'prof-2' });
    expect(sessions.update).toHaveBeenNthCalledWith(2, 'new-1', { runtimeContext: { runtimeKind: 'chat', architectureContext: { projectPath: '/tmp/alpha', executionCwd: '/tmp/alpha' } } });
    expect(chat.submitPrompt).toHaveBeenCalledWith({ sessionId: 'new-1', content: 'hi' });
  });
  it('uses web defaults when nothing is chosen', async () => {
    const { service, sessions } = harness();
    await service.create(base);
    expect(sessions.create).toHaveBeenCalledWith(expect.objectContaining({ personaId: 'default', projectId: 'system:none' }));
    expect(sessions.update).toHaveBeenCalledTimes(1);
    expect(sessions.update).toHaveBeenCalledWith('new-1', { personaId: 'default', executionProfileId: 'prof-1' });
  });
  it('resolves a saved API provider choice to a direct execution profile', async () => {
    const { service, sessions, profiles } = harness();
    await service.create({ ...base, executionProfileId: 'api:c1' });
    expect(profiles.resolveDirect).toHaveBeenCalledWith({ credentialId: 'c1', model: 'x/y' });
    expect(sessions.update).toHaveBeenCalledWith('new-1', { personaId: 'default', executionProfileId: 'resolved-1' });
  });
  it.each([
    [{ personaId: 'ghost' }, 'unknown_persona'], [{ projectId: 'ghost' }, 'unknown_project'],
    [{ executionProfileId: 'off' }, 'unknown_profile'], [{ executionProfileId: 'api:c2' }, 'unknown_profile'],
    [{ mode: 'workflow' as const, workflowId: 'ghost' }, 'unknown_workflow'], [{ mode: 'root' as never }, 'invalid_mode'],
  ])('rejects unknown ids before creating anything %#', async (extra, reason) => {
    const { service, sessions } = harness();
    await expect(service.create({ ...base, ...extra })).resolves.toEqual({ status: 'rejected', reason });
    expect(sessions.create).not.toHaveBeenCalled();
  });
  it('requires a profile when no default or persona recommendation exists', async () => {
    const { service, profiles, sessions } = harness();
    profiles.list.mockResolvedValue([]);
    await expect(service.create(base)).resolves.toEqual({ status: 'rejected', reason: 'profile_required' });
    expect(sessions.create).not.toHaveBeenCalled();
  });
  it('starts a workflow run with the web run context and workflow scope', async () => {
    const { service, sessions, architecture, chat } = harness();
    await expect(service.create({ ...base, mode: 'workflow', workflowId: 'wf-a' })).resolves.toEqual({ status: 'created', sessionId: 'new-1' });
    expect(sessions.create).toHaveBeenCalledWith(expect.objectContaining({ runtimeContext: { runtimeKind: 'chat', architectureContext: { schemaId: 'wf-a' } } }));
    expect(sessions.update).toHaveBeenCalledWith('new-1', { runtimeContext: { runtimeKind: 'chat', architectureContext: { schemaId: 'wf-a', schemaName: 'WF-A', displayLabel: 'WF-A' } } });
    expect(architecture.createRunAsync).toHaveBeenCalledWith({ schemaId: 'wf-a', prompt: 'hi', slotOverrides: {}, executionMode: 'subagent_execution',
      context: { maxArchitectureSteps: 64, maxArchitectureNodeVisits: 4, maxArchitectureSubagentIterations: 30, parentSessionId: 'new-1',
        hostSessionId: 'new-1', historySessionId: 'new-1', sessionSurface: 'host-envelope' } });
    expect(chat.submitPrompt).not.toHaveBeenCalled();
  });
  it('routes the goal master workflow through the agent-flow runtime', async () => {
    const { service, flows, architecture } = harness();
    await service.create({ ...base, mode: 'workflow', workflowId: 'goal-master-delivery-loop' });
    expect(flows.start).toHaveBeenCalledWith(expect.objectContaining({ flowId: 'goal_guard_delivery_loop', goal: 'hi', parentSessionId: 'new-1', startMode: 'durable',
      context: expect.objectContaining({ requireGoalMasterLoopProof: true, hostSessionId: 'new-1' }) }));
    expect(architecture.createRunAsync).not.toHaveBeenCalled();
  });
  it('reports launch_failed without throwing when a backend step fails', async () => {
    const { service, architecture } = harness();
    architecture.createRunAsync.mockRejectedValueOnce(new Error('boom'));
    await expect(service.create({ ...base, mode: 'workflow', workflowId: 'wf-a' })).resolves.toEqual({ status: 'rejected', reason: 'launch_failed' });
  });
});
