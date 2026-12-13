import { describe, expect, it, vi } from 'vitest';
import { RemoteLaunchWorkflowAdapter } from './remote-launch.workflow-adapter';

function build() {
  const registry = { findAll: vi.fn().mockReturnValue([{ id: 'a', name: 'A', big: 1 }]), findOne: vi.fn().mockImplementation((id: string) => id === 'a' ? { id: 'a', name: 'A' } : null) };
  const runtime = { createRunAsync: vi.fn().mockResolvedValue({ id: 'run' }) };
  return { adapter: new RemoteLaunchWorkflowAdapter(registry as never, runtime as never), runtime };
}
describe('RemoteLaunchWorkflowAdapter', () => {
  it('lists and finds schemas as id and name', () => {
    const { adapter } = build();
    expect(adapter.list()).toEqual([{ id: 'a', name: 'A' }]);
    expect(adapter.find('a')).toEqual({ id: 'a', name: 'A' });
    expect(adapter.find('zz')).toBeNull();
  });
  it('starts a subagent_execution run without slot overrides', async () => {
    const { adapter, runtime } = build();
    await adapter.startRun({ schemaId: 'a', prompt: 'p', context: { k: 1 } });
    expect(runtime.createRunAsync).toHaveBeenCalledWith({ schemaId: 'a', prompt: 'p', slotOverrides: {}, executionMode: 'subagent_execution', context: { k: 1 } });
  });
});
