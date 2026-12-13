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
