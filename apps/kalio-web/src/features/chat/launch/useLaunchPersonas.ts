import { useEffect, useMemo, useRef, useState } from 'react';
import type { ExecutionProfile, Persona } from '@kalio/types';
import { apiClient, getExecutionProfiles } from '../../../services/apiClient';
import { decisionSettingsRequest } from '../../settings/decision-settings.transport';
import { useActiveProviderProfile } from './useActiveProviderProfile';

/** Profile of sessions without a choice of their own; it means "whatever provider is active". */
const UNCHOSEN_PROFILE_ID = 'local-direct-default';

const NO_PROFILES: ExecutionProfile[] = [];
const NO_PERSONAS: Persona[] = [];

export function useLaunchPersonas(
  activePersonaId: string | null | undefined,
  activeExecutionProfileId?: string | null,
  { preselectActiveProvider = false, refreshKey }: { preselectActiveProvider?: boolean; refreshKey?: unknown } = {},
) {
  const [personas, setPersonas] = useState<Persona[] | null>(null);
  const [loadedProfiles, setLoadedProfiles] = useState<ExecutionProfile[] | null>(null);
  const [selectedPersonaId, setSelectedPersonaId] = useState(activePersonaId ?? 'default');
  const [selectedExecutionProfileId, setSelectedExecutionProfileId] = useState(activeExecutionProfileId ?? '');
  // undefined: not known yet; null: no default was saved
  const [defaultExecutionProfileId, setDefaultExecutionProfileId] = useState<string | null>();

  useEffect(() => {
    apiClient
      .get<Persona[]>('/api/personas')
      .then((response) => setPersonas(response.data))
      .catch((err: unknown) => console.error('[LaunchScreen] personas load failed', err));
    getExecutionProfiles()
      .then((profiles) => setLoadedProfiles(profiles.filter(isUserSelectableProfile)))
      .catch((err: unknown) => console.error('[LaunchScreen] execution profiles load failed', err));
  }, []);

  useEffect(() => {
    let alive = true;
    decisionSettingsRequest('/api/runtime/default-profile')
      .then((response) => response.json() as Promise<{ executionProfileId: string | null }>)
      .then((response) => { if (alive) setDefaultExecutionProfileId(response.executionProfileId); })
      .catch((err: unknown) => console.error('[LaunchScreen] default runtime load failed', err));
    return () => { alive = false; };
  }, [activePersonaId, activeExecutionProfileId]);

  useEffect(() => {
    setSelectedPersonaId(activePersonaId ?? 'default');
  }, [activePersonaId]);

  const personaProfileId = personas?.find((persona) => persona.id === (activePersonaId ?? 'default'))?.executionProfileId;
  // An explicit choice that is unavailable must stay visible as missing, so it also blocks the active provider.
  const nothingChosen = personas !== null && loadedProfiles !== null && defaultExecutionProfileId === null
    && isUnchosen(activeExecutionProfileId) && isUnchosen(personaProfileId);
  const activeProviderProfile = useActiveProviderProfile(preselectActiveProvider && nothingChosen, loadedProfiles ?? NO_PROFILES, refreshKey);
  const executionProfiles = useMemo(() => {
    const profiles = loadedProfiles ?? NO_PROFILES;
    return !activeProviderProfile || profiles.some(({ id }) => id === activeProviderProfile.id)
      ? profiles : [...profiles, activeProviderProfile];
  }, [loadedProfiles, activeProviderProfile]);

  useEffect(() => {
    setSelectedExecutionProfileId(resolveLaunchExecutionProfileId(activeExecutionProfileId, personaProfileId, loadedProfiles ?? NO_PROFILES, defaultExecutionProfileId));
  }, [activeExecutionProfileId, activePersonaId, loadedProfiles, personaProfileId, defaultExecutionProfileId]);

  const preselectedId = useRef('');
  useEffect(() => {
    if (!activeProviderProfile) return;
    const previousId = preselectedId.current;
    preselectedId.current = activeProviderProfile.id;
    setSelectedExecutionProfileId((current) => !current || current === previousId ? activeProviderProfile.id : current);
  }, [activeProviderProfile, activeExecutionProfileId, activePersonaId]);

  const selectPersona = (personaId: string) => {
    setSelectedPersonaId(personaId);
    const recommendation = personas?.find((persona) => persona.id === personaId)?.executionProfileId;
    if (recommendation && executionProfiles.some((profile) => profile.id === recommendation)) {
      setSelectedExecutionProfileId(recommendation);
    }
  };

  return {
    personas: personas ?? NO_PERSONAS,
    executionProfiles,
    selectedPersonaId,
    selectPersona,
    setSelectedPersonaId,
    selectedExecutionProfileId,
    setSelectedExecutionProfileId,
  };
}

function isUnchosen(profileId: string | null | undefined): boolean {
  return !profileId || profileId === UNCHOSEN_PROFILE_ID;
}

function isUserSelectableProfile(profile: ExecutionProfile): boolean {
  return profile.enabled
    && !(profile.kind === 'direct-llm' && profile.provider === 'mock')
    && profile.id !== UNCHOSEN_PROFILE_ID
    && !profile.name.toLowerCase().includes('mock');
}

export function resolveLaunchExecutionProfileId(
  sessionProfileId: string | null | undefined,
  personaRecommendationId: string | null | undefined,
  profiles: ExecutionProfile[],
  defaultProfileId?: string | null,
): string {
  return profiles.find((profile) => profile.id === sessionProfileId)?.id
    ?? profiles.find((profile) => profile.id === defaultProfileId)?.id
    ?? profiles.find((profile) => profile.id === personaRecommendationId)?.id
    ?? '';
}
