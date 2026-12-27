import { useEffect, useState } from 'react';
import type { ExecutionProfile } from '@kalio/types';
import { getCredentials, resolveDirectExecutionProfile } from '../../../services/apiClient';
import { getArchitectActiveCredentialId } from '../../architect/architect.api';

/** Execution profile of the provider that is active in Settings; loaded again when `refreshKey` changes. */
export function useActiveProviderProfile(
  enabled: boolean,
  profiles: ExecutionProfile[],
  refreshKey: unknown,
): ExecutionProfile | null {
  const [active, setActive] = useState<ExecutionProfile | null>(null);

  useEffect(() => {
    setActive(null);
    if (!enabled) return;
    let alive = true;
    loadActiveProviderProfile(profiles)
      .then((profile) => { if (alive) setActive(profile); })
      .catch((error: unknown) => console.error('[LaunchScreen] active provider could not be preselected', error));
    return () => { alive = false; };
  }, [enabled, profiles, refreshKey]);

  return active;
}

async function loadActiveProviderProfile(profiles: ExecutionProfile[]): Promise<ExecutionProfile | null> {
  const [credentialId, credentials] = await Promise.all([getArchitectActiveCredentialId(), getCredentials()]);
  const credential = credentials.find((candidate) => candidate.id === credentialId);
  if (!credential?.model || credential.provider === 'mock') return null;
  return profiles.find((profile) => profile.kind === 'direct-llm'
    && profile.authProfileId === credential.id && profile.model === credential.model)
    ?? resolveDirectExecutionProfile({ credentialId: credential.id, model: credential.model });
}
