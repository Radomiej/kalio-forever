import type { CreateInput, CreateOptions } from '../protocol';

export const MAX_PROMPT_BYTES = 8 * 1024;
export type NewChatMode = 'chat' | 'workflow';
export type NewChatDraft = { mode: NewChatMode; personaId: string; workflowId: string; projectId: string; profileId: string; prompt: string };

/** Same preselection as the web launch screen: default persona, no project, default (else persona-recommended) profile. */
export function initialDraft(options: CreateOptions): NewChatDraft {
  return { mode: 'chat', personaId: options.defaults.personaId, workflowId: options.workflows[0]?.id ?? '',
    projectId: options.defaults.projectId, profileId: options.defaults.executionProfileId ?? '', prompt: '' };
}
/** A persona's recommended profile is preselected when it is still selectable. */
export function withPersona(draft: NewChatDraft, options: CreateOptions, personaId: string): NewChatDraft {
  const recommended = options.personas.find(persona => persona.id === personaId)?.executionProfileId;
  const usable = recommended !== undefined && options.executionProfiles.some(profile => profile.id === recommended);
  return { ...draft, personaId, ...(usable ? { profileId: recommended } : {}) };
}
export function promptBytes(prompt: string): number { return new TextEncoder().encode(prompt).length; }
export function canSend(draft: NewChatDraft, sending: boolean): boolean {
  return !sending && draft.prompt.trim().length > 0 && promptBytes(draft.prompt.trim()) <= MAX_PROMPT_BYTES && draft.profileId !== ''
    && (draft.mode === 'chat' ? draft.personaId !== '' : draft.workflowId !== '');
}
export function buildInput(draft: NewChatDraft): CreateInput {
  return { mode: draft.mode, prompt: draft.prompt.trim(), projectId: draft.projectId, executionProfileId: draft.profileId,
    ...(draft.mode === 'chat' ? { personaId: draft.personaId } : { workflowId: draft.workflowId }) };
}
