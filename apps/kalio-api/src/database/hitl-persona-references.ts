/**
 * HITL settings that decide whether a persona is in use (T-09B, docs/spec/hitl-persona-delete-guard.md).
 * Lives in the database layer because HitlModule imports PersonaModule, so persona code cannot import HITL.
 *
 * SYNC NOTE: the "active when" rule mirrors HitlConfigService.updateConfig (ensurePersonaExists) and the
 * FE approval-select enable rule in HITLSettingsPanel.tsx. Defaults for missing rows are all inactive
 * (mode manual, fallback false, unattended pause, external false). A malformed jevFallbackToPersona is
 * treated as inactive here, while HitlConfigService.getConfig throws on it.
 */
export const HITL_PERSONA_RULE_KEYS = {
  mode: 'hitl.mode',
  autoPersonaId: 'hitl.autoPersonaId',
  jevFallbackToPersona: 'hitl.jevFallbackToPersona',
  unattendedFallback: 'hitl.unattendedFallback',
  representativePersonaId: 'hitl.representativePersonaId',
  externalPolicyEnabled: 'hitl.externalPolicyEnabled',
  externalPolicyPersonaId: 'hitl.externalPolicyPersonaId',
} as const;

const K = HITL_PERSONA_RULE_KEYS;

/** Active HITL roles that use `personaId`, in fixed order; `settings` comes from AppSettingsService.getAll('hitl.'). */
export function hitlRolesUsingPersona(settings: Record<string, string>, personaId: string): string[] {
  const uses = (key: string) => (settings[key]?.trim() ?? '') === personaId;
  const mode = settings[K.mode];
  const roles: string[] = [];
  if ((mode === 'auto' || (mode === 'jev' && settings[K.jevFallbackToPersona] === 'true')) && uses(K.autoPersonaId)) {
    roles.push('approval persona');
  }
  if (settings[K.unattendedFallback] === 'representative' && uses(K.representativePersonaId)) roles.push('representative');
  if (settings[K.externalPolicyEnabled] === 'true' && uses(K.externalPolicyPersonaId)) roles.push('external policy persona');
  return roles;
}
