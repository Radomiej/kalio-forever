import { describe, expect, it } from 'vitest';
import { HITL_PERSONA_RULE_KEYS, hitlRolesUsingPersona } from './hitl-persona-references';

const K = HITL_PERSONA_RULE_KEYS;

describe('hitlRolesUsingPersona (T-09B)', () => {
  it('exports the seven HITL setting keys the rule reads', () => {
    expect(K).toEqual({
      mode: 'hitl.mode',
      autoPersonaId: 'hitl.autoPersonaId',
      jevFallbackToPersona: 'hitl.jevFallbackToPersona',
      unattendedFallback: 'hitl.unattendedFallback',
      representativePersonaId: 'hitl.representativePersonaId',
      externalPolicyEnabled: 'hitl.externalPolicyEnabled',
      externalPolicyPersonaId: 'hitl.externalPolicyPersonaId',
    });
  });

  it.each([
    [{ [K.mode]: 'auto', [K.autoPersonaId]: 'p1' }, ['approval persona']],
    [{ [K.mode]: 'jev', [K.jevFallbackToPersona]: 'true', [K.autoPersonaId]: 'p1' }, ['approval persona']],
    [{ [K.mode]: 'jev', [K.jevFallbackToPersona]: 'false', [K.autoPersonaId]: 'p1' }, []],
    [{ [K.mode]: 'jev', [K.jevFallbackToPersona]: 'yes', [K.autoPersonaId]: 'p1' }, []],
    [{ [K.mode]: 'jev', [K.autoPersonaId]: 'p1' }, []],
    [{ [K.mode]: 'manual', [K.autoPersonaId]: 'p1' }, []],
    [{ [K.mode]: 'ollama', [K.jevFallbackToPersona]: 'true', [K.autoPersonaId]: 'p1' }, []],
    [{ [K.mode]: 'AUTO', [K.autoPersonaId]: 'p1' }, []],
    [{ [K.mode]: 'auto', [K.autoPersonaId]: '  p1  ' }, ['approval persona']],
    [{ [K.unattendedFallback]: 'representative', [K.representativePersonaId]: 'p1' }, ['representative']],
    [{ [K.unattendedFallback]: 'pause', [K.representativePersonaId]: 'p1' }, []],
    [{ [K.externalPolicyEnabled]: 'true', [K.externalPolicyPersonaId]: 'p1' }, ['external policy persona']],
    [{ [K.externalPolicyEnabled]: 'false', [K.externalPolicyPersonaId]: 'p1' }, []],
    [{ [K.mode]: 'auto', [K.autoPersonaId]: 'other' }, []],
    [{}, []],
  ])('%j → %j', (settings, roles) => {
    expect(hitlRolesUsingPersona(settings, 'p1')).toEqual(roles);
  });

  it('names every active role in table order', () => {
    expect(hitlRolesUsingPersona({
      [K.externalPolicyEnabled]: 'true', [K.externalPolicyPersonaId]: 'p1',
      [K.unattendedFallback]: 'representative', [K.representativePersonaId]: 'p1',
      [K.mode]: 'auto', [K.autoPersonaId]: 'p1',
    }, 'p1')).toEqual(['approval persona', 'representative', 'external policy persona']);
  });
});
