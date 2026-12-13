import { useEffect, useState } from 'react';
import type { Credential, ExecutionProfile } from '@kalio/types';
import { getCredentials } from '../../../services/apiClient';

export interface ApiProviderChoice {
  credentialId: string;
  provider: string;
  model: string;
}

/**
 * Saved API credentials as launchable "API provider" choices. A choice is hidden when a direct-llm
 * execution profile for the same credential and model already exists in the picker; otherwise the
 * profile is resolved on selection through POST /api/runtime/profiles/direct/resolve.
 */
export function useApiProviderChoices(profiles: ExecutionProfile[]): ApiProviderChoice[] {
  const [credentials, setCredentials] = useState<Credential[]>([]);

  useEffect(() => {
    let alive = true;
    Promise.resolve()
      .then(() => getCredentials())
      .then((list) => { if (alive) setCredentials(list); })
      .catch((error: unknown) => console.error('[ExecutionProfileCombobox] API provider load failed', error));
    return () => { alive = false; };
  }, []);

  return credentials
    .filter((credential) => credential.model && credential.provider !== 'mock')
    .filter((credential) => !profiles.some((profile) => profile.kind === 'direct-llm'
      && profile.authProfileId === credential.id && profile.model === credential.model))
    .map((credential) => ({ credentialId: credential.id, provider: credential.provider, model: credential.model ?? '' }));
}
