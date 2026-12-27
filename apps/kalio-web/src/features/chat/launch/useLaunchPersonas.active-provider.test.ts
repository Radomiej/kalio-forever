import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Credential, ExecutionProfile, Persona } from '@kalio/types';
import { useLaunchPersonas } from './useLaunchPersonas';

const api = vi.hoisted(() => ({
  get: vi.fn(), getExecutionProfiles: vi.fn(), getCredentials: vi.fn(), resolveDirectExecutionProfile: vi.fn(),
  activeCredentialId: vi.fn(), defaultProfile: vi.fn(),
}));
vi.mock('../../../services/apiClient', () => ({
  apiClient: { get: api.get }, getExecutionProfiles: api.getExecutionProfiles,
  getCredentials: api.getCredentials, resolveDirectExecutionProfile: api.resolveDirectExecutionProfile,
}));
vi.mock('../../architect/architect.api', () => ({ getArchitectActiveCredentialId: api.activeCredentialId }));
vi.mock('../../settings/decision-settings.transport', () => ({ decisionSettingsRequest: api.defaultProfile }));

const profile = (id: string, extra: Partial<ExecutionProfile> = {}): ExecutionProfile => ({
  id, name: id, kind: 'direct-llm', provider: 'custom', model: 'm1', approvalMode: 'kalio_strict',
  enabled: true, capabilitiesVersion: '1', createdAt: 1, updatedAt: 1, ...extra,
});
const active = profile('active', { authProfileId: 'cred' });
const setup = (options: { profiles?: ExecutionProfile[]; defaultId?: string | null; personaProfileId?: string; provider?: string } = {}): void => {
  api.get.mockResolvedValue({ data: [{ id: 'default', name: 'Default', executionProfileId: options.personaProfileId } as Persona] });
  api.getExecutionProfiles.mockResolvedValue(options.profiles ?? []);
  api.defaultProfile.mockResolvedValue({ json: async () => ({ executionProfileId: options.defaultId ?? null }) });
  api.activeCredentialId.mockResolvedValue('cred');
  api.getCredentials.mockResolvedValue([{ id: 'cred', provider: options.provider ?? 'custom', model: 'm1' } as Credential]);
  api.resolveDirectExecutionProfile.mockResolvedValue(active);
};
const settle = (): Promise<void> => act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
const launch = (sessionProfileId?: string) => renderHook(
  ({ refreshKey, personaId }: { refreshKey: string; personaId?: string }) => useLaunchPersonas(personaId ?? 'default', sessionProfileId, { preselectActiveProvider: true, refreshKey }),
  { initialProps: { refreshKey: 'a' } as { refreshKey: string; personaId?: string } },
);

describe('new chat starts with the active provider', () => {
  beforeEach(() => vi.resetAllMocks());

  it.each([undefined, 'local-direct-default'])('selects it when nothing else was chosen (chat profile %s)', async (sessionProfileId) => {
    setup();
    const { result } = launch(sessionProfileId);
    await waitFor(() => expect(result.current.selectedExecutionProfileId).toBe('active'));
    expect(api.resolveDirectExecutionProfile).toHaveBeenCalledWith({ credentialId: 'cred', model: 'm1' });
    expect(result.current.executionProfiles.map(({ id }) => id)).toEqual(['active']);
  });

  it('reuses its existing profile', async () => {
    setup({ profiles: [profile('other'), active] });
    const { result } = launch();
    await waitFor(() => expect(result.current.selectedExecutionProfileId).toBe('active'));
    expect(api.resolveDirectExecutionProfile).not.toHaveBeenCalled();
  });

  it.each([
    ['the saved default', { defaultId: 'chosen' }, undefined],
    ['the persona recommendation', { personaProfileId: 'chosen' }, undefined],
    ['the choice of this chat', {}, 'chosen'],
  ])('keeps %s', async (_name, options, sessionProfileId) => {
    setup({ ...options, profiles: [profile('chosen'), active] });
    const { result } = launch(sessionProfileId);
    await settle();
    expect(result.current.selectedExecutionProfileId).toBe('chosen');
  });

  it.each([
    ['the saved default', { defaultId: 'gone' }, undefined],
    ['the persona recommendation', { personaProfileId: 'gone' }, undefined],
    ['the choice of this chat', {}, 'gone'],
  ])('does not silently replace %s when it is unavailable', async (_name, options, sessionProfileId) => {
    setup({ ...options, profiles: [active] });
    const { result } = launch(sessionProfileId);
    await settle();
    expect(result.current.selectedExecutionProfileId).toBe('');
  });

  it('never selects the mock provider', async () => {
    setup({ provider: 'mock' });
    const { result } = launch();
    await settle();
    expect(result.current.selectedExecutionProfileId).toBe('');
  });

  it('does not replace a choice made while it was loading', async () => {
    setup({ profiles: [profile('mine')] });
    let finish: (value: ExecutionProfile) => void = () => undefined;
    api.resolveDirectExecutionProfile.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    const { result } = launch();
    await waitFor(() => expect(api.resolveDirectExecutionProfile).toHaveBeenCalled());
    act(() => result.current.setSelectedExecutionProfileId('mine'));
    await act(async () => finish(active));
    expect(result.current.selectedExecutionProfileId).toBe('mine');
  });

  it('stays selected when another new chat uses a different persona', async () => {
    setup();
    const { result, rerender } = launch();
    await waitFor(() => expect(result.current.selectedExecutionProfileId).toBe('active'));
    rerender({ refreshKey: 'a', personaId: 'writer' });
    await settle();
    expect(result.current.selectedExecutionProfileId).toBe('active');
  });

  it('changes with the active provider unless the user chose one', async () => {
    setup({ profiles: [profile('mine')] });
    const { result, rerender } = launch();
    await waitFor(() => expect(result.current.selectedExecutionProfileId).toBe('active'));
    api.resolveDirectExecutionProfile.mockResolvedValue(profile('second'));
    rerender({ refreshKey: 'b' });
    await waitFor(() => expect(result.current.selectedExecutionProfileId).toBe('second'));
    act(() => result.current.setSelectedExecutionProfileId('mine'));
    rerender({ refreshKey: 'c' });
    await settle();
    expect(result.current.selectedExecutionProfileId).toBe('mine');
  });

  it('follows a provider that was saved in Settings afterwards', async () => {
    setup();
    api.activeCredentialId.mockResolvedValueOnce(null);
    const { result, rerender } = launch();
    await settle();
    expect(result.current.selectedExecutionProfileId).toBe('');
    rerender({ refreshKey: 'b' });
    await waitFor(() => expect(result.current.selectedExecutionProfileId).toBe('active'));
  });
});
