/**
 * TODO: legacy fallback — recognizes built-in prompts from versions that did not record what they had written. Used
 * only at the first start with the seed ledger (docs/spec/seeded-items.md).
 */
/** Versions up to 1.5.1 shipped some prompts with a dash and an arrow garbled by a wrong encoding. */
function repairGarbledCharacters(prompt: string): string {
  return prompt.replaceAll('\u00e2\u20ac\u201d', '\u2014').replaceAll('\u00e2\u2020\u2019', '\u2192');
}

export function isOutdatedSeedPrompt(
  personaId: string,
  existingPrompt: string | null | undefined,
  nextPrompt: string,
): boolean {
  if (typeof existingPrompt !== 'string') {
    return false;
  }

  if (existingPrompt === nextPrompt) {
    return false;
  }

  if (repairGarbledCharacters(existingPrompt) === nextPrompt) {
    return true;
  }

  if (matchesLegacyCliPrompt(personaId, existingPrompt)) {
    return true;
  }

  if (
    personaId === 'orchestrator'
    && (
      existingPrompt.includes('For real project files under an allowed local directory, use fs_read, fs_list, and fs_write')
      || !existingPrompt.includes('Produce a delegation packet before routing')
    )
  ) {
    return true;
  }

  if (
    personaId === 'agent-orchestrator'
    && (
      !existingPrompt.includes('planning/prototyping, implementation, and refactor/QA')
      || !existingPrompt.includes('seeded/no live search')
      || !existingPrompt.includes('project reconnaissance work yourself by default')
      || !existingPrompt.includes('Produce a task packet before routing')
    )
  ) {
    return true;
  }

  if (personaId !== 'designer') {
    return false;
  }

  const matchesRigidLegacyPrompt = existingPrompt.includes('Build every app using this structure:')
    && existingPrompt.includes('Dark theme by default')
    && existingPrompt.includes('Every app MUST have at least 2 pages with working navigation');

  const matchesPreviousVfsFirstSeed = existingPrompt.includes(
    'When the user asks for a prototype page or website, do not jump straight to raapp_create. Work in VFS first and finish with a design_preview result.',
  ) && existingPrompt.includes(
    'Use the exact tool names: vfs_list, vfs_read, vfs_write, design_preview, raapp_create',
  ) && existingPrompt.includes(
    'Never mention or attempt file_write, file_read, write_file, read_file, or other aliases - they do not exist here',
  ) && !existingPrompt.includes('image_generate')
    && !existingPrompt.includes('image_view')
    && !existingPrompt.includes('image_edit');

  return matchesRigidLegacyPrompt || matchesPreviousVfsFirstSeed;
}

function matchesLegacyCliPrompt(personaId: string, existingPrompt: string): boolean {
  if (personaId === 'orchestrator') {
    const matchesRunCliOnlySeed = !existingPrompt.includes('spawn_cli_agent')
      && existingPrompt.includes('Prefer run_subagent for bounded research, analysis, and specialist reasoning.')
      && existingPrompt.includes('Use run_cli_agent only for concrete implementation tasks with explicit acceptance criteria.');
    const matchesMixedOneShotSeed = existingPrompt.includes('spawn_cli_agent')
      && existingPrompt.includes('Use run_cli_agent for one-shot implementation tasks with explicit acceptance criteria.')
      && !existingPrompt.includes('in graph mode prefer durable spawn_cli_agent plus status polling');
    return matchesRunCliOnlySeed || matchesMixedOneShotSeed;
  }

  if (personaId === 'dev') {
    const matchesRunCliOnlySeed = !existingPrompt.includes('spawn_cli_agent')
      && existingPrompt.includes('run_cli_agent: delegates a coding task to one of the configured CLI coding agents')
      && existingPrompt.includes('## Workflow');
    const matchesMixedCliSeed = existingPrompt.includes('spawn_cli_agent')
      && existingPrompt.includes('run_cli_agent: delegates a coding task to one of the configured CLI coding agents')
      && !existingPrompt.includes('Use only the tools visible in the current runtime.');
    return matchesRunCliOnlySeed || matchesMixedCliSeed;
  }

  if (personaId === 'jony') {
    if (existingPrompt.includes('spawn_cli_agent')) {
      return false;
    }
    return existingPrompt.includes('If delegation is needed, use run_subagent or run_cli_agent with precise acceptance criteria.')
      && existingPrompt.includes('Never leave the task half-done when tools allow completion.');
  }

  return false;
}
