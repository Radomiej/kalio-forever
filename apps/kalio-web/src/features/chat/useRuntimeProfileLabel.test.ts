import { renderHook, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { ExecutionProfile } from '@kalio/types';
import { getExecutionProfiles } from '../../services/apiClient';
import { useRuntimeProfileLabel } from './useRuntimeProfileLabel';

vi.mock('../../services/apiClient', () => ({ getExecutionProfiles: vi.fn() }));

const profile = (id: string, model: string): ExecutionProfile => ({
  id, name: id, kind: 'direct-llm', provider: 'custom', model, approvalMode: 'kalio_strict',
  enabled: true, capabilitiesVersion: '1', createdAt: 1, updatedAt: 1,
});

it('names the model of a profile that was created after the page opened', async () => {
  vi.mocked(getExecutionProfiles).mockResolvedValueOnce([profile('first', 'm1')])
    .mockResolvedValue([profile('first', 'm1'), profile('new', 'm2')]);
  const { result, rerender } = renderHook(({ id }) => useRuntimeProfileLabel({ executionProfileId: id }), { initialProps: { id: 'first' } });
  await waitFor(() => expect(result.current.model).toBe('m1'));
  rerender({ id: 'new' });
  await waitFor(() => expect(result.current).toEqual({ provider: 'Custom LLM', model: 'm2' }));
  expect(getExecutionProfiles).toHaveBeenCalledTimes(2);
});
