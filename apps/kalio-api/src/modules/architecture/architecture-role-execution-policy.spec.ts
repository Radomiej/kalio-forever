import { describe, expect, it } from 'vitest';
import type { ArchitectureRoleSlot } from '@kalio/types';
import { ArchitectureRoleExecutionPolicy } from './architecture-role-execution-policy';
import type { ArchitectureRoleExecutionInput } from './architecture-role-executor';

const slot = (id: string, slotType: ArchitectureRoleSlot['slotType'] = 'participant'): ArchitectureRoleSlot => ({
  id, label: id, description: '', slotType, defaultPersonaId: 'designer', allowedPersonaTags: [], required: true, canOverrideAtRunStart: true,
});
const input = (roleSlot: ArchitectureRoleSlot) => ({ slot: roleSlot, run: { context: {} } }) as unknown as ArchitectureRoleExecutionInput;

describe('ArchitectureRoleExecutionPolicy.autoApproveToolsForSlot', () => {
  const policy = new ArchitectureRoleExecutionPolicy();

  it.each(['designer', 'designer_1', 'ux_designer'])('auto-approves only VFS writes for the %s design slot (images keep HITL)', (id) => {
    expect(policy.autoApproveToolsForSlot(input(slot(id)))).toEqual(['vfs_write']);
  });

  it('does not auto-approve anything for other participants', () => {
    expect(policy.autoApproveToolsForSlot(input(slot('user_advocate')))).toBeUndefined();
  });
});

describe('ArchitectureRoleExecutionPolicy.mockupViewInstruction', () => {
  const policy = new ArchitectureRoleExecutionPolicy();
  const withNode = (roleSlot: ArchitectureRoleSlot, allowedToolNames?: string[]) => ({
    ...input(roleSlot), node: allowedToolNames ? { toolOverride: { allowedToolNames } } : undefined,
  }) as unknown as ArchitectureRoleExecutionInput;

  it.each([['frontend', 'tool_executor'], ['frontend_2', 'tool_executor'], ['frontend', 'participant']] as const)(
    'tells the %s %s slot to view designer mockups with image_view before implementing', (id, slotType) => {
      expect(policy.mockupViewInstruction(withNode(slot(id, slotType)))).toMatch(/images\/.*image_view/);
    },
  );

  it('stays silent when a node override removes image_view', () => {
    expect(policy.mockupViewInstruction(withNode(slot('frontend', 'tool_executor'), ['vfs_read']))).toBeNull();
  });

  it.each(['backend', 'designer_1', 'frontend_lead'])('stays silent for %s', (id) => {
    expect(policy.mockupViewInstruction(withNode(slot(id, 'tool_executor')))).toBeNull();
  });
});
