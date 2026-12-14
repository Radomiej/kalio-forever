import type { Persona } from '@kalio/types';
import type { HitlConfig } from './hitl-settings.types';

/**
 * SYNC NOTE (T-09B): mirrors the approval-persona rule in apps/kalio-api/src/database/hitl-persona-references.ts
 * and HitlConfigService.updateConfig — the approval persona is used in auto mode, or in Jev with persona fallback.
 */
export function approvalPersonaActive(config: HitlConfig): boolean {
  return config.mode === 'auto' || (config.mode === 'jev' && config.jevFallbackToPersona === true);
}

/** A stored id is "deleted" only once the personas list has loaded and it is missing from it. */
function isDeletedPersona(selectedId: string | null, personas: Persona[], loaded: boolean): selectedId is string {
  return loaded && selectedId !== null && !personas.some((persona) => persona.id === selectedId);
}

/** Persona options for a HITL select, plus a "Deleted persona" option so a stale stored id still matches. */
export function HitlPersonaOptions({ personas, selectedId, loaded }: {
  personas: Persona[];
  selectedId: string | null;
  loaded: boolean;
}) {
  return (
    <>
      {personas.map((persona) => (
        <option key={persona.id} value={persona.id}>{persona.name}</option>
      ))}
      {isDeletedPersona(selectedId, personas, loaded) && <option value={selectedId}>Deleted persona</option>}
    </>
  );
}

/** Warning for a stale stored id, shown only while its HITL role is active (its select is enabled). */
export function DeletedPersonaWarning({ personas, selectedId, loaded, active }: {
  personas: Persona[];
  selectedId: string | null;
  loaded: boolean;
  active: boolean;
}) {
  if (!active || !isDeletedPersona(selectedId, personas, loaded)) return null;
  return <p className="text-xs text-warning">The selected persona no longer exists. Choose another persona.</p>;
}
