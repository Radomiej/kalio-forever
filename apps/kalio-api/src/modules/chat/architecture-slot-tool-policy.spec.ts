import { describe, expect, it } from 'vitest';
import type { ArchitectureExecutionEvent, ArchitectureRoleSlot, ArchitectureSchemaNode } from '@kalio/types';
import { buildArchitectureSlotToolPolicy } from './architecture-slot-tool-policy';

describe('buildArchitectureSlotToolPolicy', () => {
  const implementer: ArchitectureRoleSlot = { ...orchestratorSlot, id: 'implementer', slotType: 'tool_executor' };
  const readTools = ['fs_read', 'fs_list', 'vfs_read', 'vfs_list', 'vfs_grep_search', 'vfs_file_search', 'terminal_output'];
  const context = { projectPath: 'C:\\project', executionCwd: 'C:\\project', architectureCliAgentsEnabled: false };
  const evidence = (toolName: string): ArchitectureExecutionEvent[] => [{
    id: 'upstream', runId: 'run', sequence: 1, type: 'participant_output', createdAt: 1, message: 'Upstream evidence',
    data: { toolEvidence: { successfulToolNames: [toolName], targetPaths: ['C:\\project\\unrelated.ts'] } },
  }];

  it.each(['fs_list', 'fs_read', 'vfs_list', 'vfs_read'])('keeps corrective reads after upstream %s evidence with CLI delegation disabled', (toolName) => {
    const policy = buildArchitectureSlotToolPolicy({ slot: implementer, architectureContext: context, incomingEvents: evidence(toolName) });
    expect(policy?.allowedToolNames).toEqual(expect.arrayContaining([...readTools, 'fs_edit']));
    expect(policy?.allowedToolNames).not.toContain('spawn_cli_agent');
  });

  it.each(['designer', 'ux_designer', 'designer_1', 'designer_3'])('lets the %s participant write VFS and generate images with confirmation kept', (id) => {
    const policy = buildArchitectureSlotToolPolicy({ slot: { ...orchestratorSlot, id, slotType: 'participant' }, architectureContext: {} });
    expect(policy?.allowedToolNames).toEqual(expect.arrayContaining(['vfs_read', 'vfs_write', 'image_generate']));
    expect(policy?.stripRequiresConfirmation).toBeUndefined();
  });

  it.each([
    ['frontend', 'tool_executor'], ['frontend_2', 'tool_executor'], ['frontend', 'participant'],
  ] as const)('lets the %s %s slot view the designer mockup with image_view', (id, slotType) => {
    const policy = buildArchitectureSlotToolPolicy({ slot: { ...orchestratorSlot, id, slotType }, architectureContext: {} });
    expect(policy?.allowedToolNames).toEqual(expect.arrayContaining(['vfs_read', 'image_view']));
    expect(policy?.allowedToolNames).not.toContain('image_generate');
  });

  it.each([['backend', 'tool_executor'], ['user_advocate', 'participant'], ['frontend_lead', 'participant']] as const)('keeps image_view away from the %s %s slot', (id, slotType) => {
    const policy = buildArchitectureSlotToolPolicy({ slot: { ...orchestratorSlot, id, slotType }, architectureContext: {} });
    expect(policy?.allowedToolNames).not.toContain('image_view');
  });

  it('keeps image_generate and vfs_write away from non-design participants', () => {
    const policy = buildArchitectureSlotToolPolicy({ slot: { ...orchestratorSlot, id: 'user_advocate', slotType: 'participant' }, architectureContext: {} });
    expect(policy?.allowedToolNames).not.toContain('image_generate');
    expect(policy?.allowedToolNames).not.toContain('vfs_write');
    expect(policy?.stripRequiresConfirmation).toBe(true);
  });

  it('keeps an explicit implementer override authoritative despite upstream evidence', () => {
    expect(buildArchitectureSlotToolPolicy({
      slot: implementer, architectureContext: context, incomingEvents: evidence('fs_list'),
      node: { toolOverride: { allowedToolNames: ['vfs_read'] } },
    })).toEqual({ allowedToolNames: ['vfs_read'] });
  });

  it('does not grant host reads or terminal tools without project/execution scope', () => {
    const policy = buildArchitectureSlotToolPolicy({ slot: implementer, architectureContext: {
      architectureCliAgentsEnabled: false, orchestratorScopeRestriction: true,
    }, incomingEvents: evidence('fs_read') });
    expect(policy?.allowedToolNames).toContain('vfs_read');
    for (const name of ['fs_read', 'fs_list', 'fs_edit', 'terminal_output', 'terminal_spawn']) {
      expect(policy?.allowedToolNames).not.toContain(name);
    }
  });

  it('keeps the default orchestrator policy when a node tool override is absent', () => {
    const policy = buildArchitectureSlotToolPolicy({
      slot: orchestratorSlot,
      architectureContext: {
        projectPath: 'C:\\Projekty\\kalio-forever',
        allowArchitectureOrchestratorSubagents: true,
      },
    });

    expect(policy?.allowedToolNames).toEqual(expect.arrayContaining([
      'run_subagent',
      'spawn_cli_agent',
      'get_cli_agent_status',
      'fs_read',
      'fs_list',
    ]));
  });

  it('keeps confirmation for blender_render listed in a node tool override', () => {
    const policy = buildArchitectureSlotToolPolicy({
      slot: orchestratorSlot,
      node: { toolOverride: { allowedToolNames: ['blender_render', 'vfs_read', 'image_view'] } },
      architectureContext: {},
    });
    expect(policy).toEqual({ allowedToolNames: ['blender_render', 'vfs_read', 'image_view'] });
    expect(policy?.stripRequiresConfirmation).toBeUndefined();
  });

  it('uses an explicit node tool override only for that node', () => {
    const node: Pick<ArchitectureSchemaNode, 'toolOverride'> = {
      toolOverride: {
        allowedToolNames: ['run_subagent', 'fs_read', 'fs_read'],
      },
    };

    const policy = buildArchitectureSlotToolPolicy({
      slot: orchestratorSlot,
      node,
      architectureContext: {
        projectPath: 'C:\\Projekty\\kalio-forever',
        allowArchitectureOrchestratorSubagents: true,
      },
    });

    expect(policy).toEqual({
      allowedToolNames: ['run_subagent', 'fs_read'],
    });
  });
});

const orchestratorSlot: ArchitectureRoleSlot = {
  id: 'orchestrator',
  label: 'Orchestrator',
  description: 'Routes work.',
  slotType: 'router',
  defaultPersonaId: 'agent-orchestrator',
  allowedPersonaTags: [],
  required: true,
  canOverrideAtRunStart: true,
};
