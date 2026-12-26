import { imageInputBlockReason, useComposerImages } from '../composerImages';
import { Calculator, ChevronDown, Cpu, Image, ListChecks, MessageSquare, Play, Sparkles, UserRound, Workflow } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { ExecutionProfile, Persona, Project } from '@kalio/types';
import type { ArchitectSchema } from '../../architect/architect.types';
import { PersonaCombobox } from './PersonaCombobox';
import { ProjectPicker } from '../../projects/ProjectPicker';
import { CodeIntelligenceQuickTrust } from './CodeIntelligenceQuickTrust';
import { ExecutionProfileCombobox } from './ExecutionProfileCombobox';
import { VoiceInputControl } from '../../voice/VoiceInputControl';
import { getLaunchSpeechScope } from '../../voice/voiceApi';
import { useSessionStore } from '../../../store/sessionStore';
import { countWorkflowUse, sortWorkflowOptionsByUse } from './workflowUsage';

const WELCOME_PROMPTS = [
  { text: 'What can you do?', icon: Sparkles },
  { text: 'Build a calculator app', icon: Calculator },
  { text: 'Create a todo list', icon: ListChecks },
  { text: 'Generate an image of a fox', icon: Image },
];

export interface NewChatScreenProps {
  architectures: ArchitectSchema[];
  heading: string;
  error?: string | null;
  isBusy: boolean;
  onArchitectureChange: (schemaId: string) => void;
  onDraftChange: (content: string) => void;
  onPersonaChange: (personaId: string) => void;
  onProjectPathChange: (projectPath: string) => void;
  onProjectChange?: (project: Project) => void;
  onRunImagePrompt?: (content: string, profileId: string, images: File[]) => Promise<boolean>;
  onRunPrompt: (content: string, executionProfileId?: string) => void;
  personas: Persona[];
  executionProfiles?: ExecutionProfile[];
  selectedExecutionProfileId?: string;
  onExecutionProfileChange?: (profileId: string) => void;
  projectPath: string;
  projectId?: string;
  selectedPersonaId: string;
  selectedArchitectureId: string;
  testIdPrefix: string;
  subtitle: string;
}

type LaunchMode = 'chat' | 'workflow';

type LaunchOption = {
  id: string;
  label: string;
  executionProfileId?: string;
};

function resolveWorkflowSelection(
  preferredWorkflowId: string,
  fallbackWorkflowId: string,
  workflowOptions: LaunchOption[],
): string {
  if (preferredWorkflowId !== 'single-chat' && workflowOptions.some((workflow) => workflow.id === preferredWorkflowId)) {
    return preferredWorkflowId;
  }
  if (fallbackWorkflowId && workflowOptions.some((workflow) => workflow.id === fallbackWorkflowId)) {
    return fallbackWorkflowId;
  }
  return workflowOptions[0]?.id ?? '';
}

export function NewChatScreen({
  architectures,
  heading,
  error,
  isBusy: launchBusy,
  onArchitectureChange,
  onDraftChange,
  onPersonaChange,
  onProjectPathChange,
  onProjectChange,
  onRunPrompt,
  onRunImagePrompt,
  personas,
  executionProfiles,
  selectedExecutionProfileId,
  onExecutionProfileChange,
  projectPath,
  projectId = 'system:none',
  selectedPersonaId,
  selectedArchitectureId,
  testIdPrefix,
  subtitle,
}: NewChatScreenProps) {
  const [prompt, setPrompt] = useState('');
  const [voiceScope] = useState(getLaunchSpeechScope);
  const [configurationOpen, setConfigurationOpen] = useState(false);
  const [launchMode, setLaunchMode] = useState<LaunchMode>('chat');
  const [lastWorkflowId, setLastWorkflowId] = useState(() => (
    selectedArchitectureId === 'single-chat' ? architectures[0]?.id ?? '' : selectedArchitectureId
  ));
  const didInitializeModeRef = useRef(false);
  const personaOptions: LaunchOption[] = personas.length > 0
    ? personas.map((persona) => ({ id: persona.id, label: persona.name, executionProfileId: persona.executionProfileId }))
    : [{ id: 'default', label: 'Default' }];
  const sessions = useSessionStore((state) => state.sessions);
  const workflowUseCounts = useMemo(() => countWorkflowUse(sessions), [sessions]);
  const workflowOptions: LaunchOption[] = sortWorkflowOptionsByUse(
    architectures.map((schema) => ({ id: schema.id, label: schema.name })),
    workflowUseCounts,
  );
  const activeWorkflowId = resolveWorkflowSelection(selectedArchitectureId, lastWorkflowId, workflowOptions);
  const activeArchitecture = workflowOptions.find((schema) => schema.id === activeWorkflowId) ?? null;
  const activePersona = personaOptions.find((persona) => persona.id === selectedPersonaId) ?? personaOptions[0] ?? null;
  const recommendedProfile = executionProfiles?.find((profile) => profile.id === activePersona?.executionProfileId);
  const [sendingImages, setSendingImages] = useState(false);
  const isBusy = launchBusy || sendingImages;
  const blockReason = onRunImagePrompt
    ? imageInputBlockReason(executionProfiles?.find((profile) => profile.id === selectedExecutionProfileId), launchMode === 'chat')
    : 'Image attachments are unavailable from this launch screen.';
  const imageDraft = useComposerImages(blockReason, isBusy);
  const canRun = executionProfiles === undefined || Boolean(selectedExecutionProfileId);

  useEffect(() => {
    if (selectedArchitectureId !== 'single-chat') {
      setLastWorkflowId(selectedArchitectureId);
    }
  }, [selectedArchitectureId]);

  useEffect(() => {
    if (didInitializeModeRef.current) {
      return;
    }
    didInitializeModeRef.current = true;
    setLaunchMode('chat');
    if (selectedArchitectureId !== 'single-chat') {
      onArchitectureChange('single-chat');
    }
  }, [onArchitectureChange, selectedArchitectureId]);

  useEffect(() => {
    if (launchMode !== 'workflow') {
      return;
    }
    if (activeWorkflowId && selectedArchitectureId !== activeWorkflowId) {
      onArchitectureChange(activeWorkflowId);
    }
  }, [activeWorkflowId, launchMode, onArchitectureChange, selectedArchitectureId]);

  const pickQuickPrompt = (quickPrompt: string) => {
    if (canRun) {
      submitPrompt(quickPrompt);
      return;
    }
    setPrompt(quickPrompt);
    onDraftChange(quickPrompt);
  };

  const submitPrompt = (content: string) => {
    const trimmed = content.trim();
    if (!trimmed || isBusy || !canRun) {
      return;
    }
    if (imageDraft.images.length) {
      if (blockReason || !onRunImagePrompt || !selectedExecutionProfileId) return;
      setSendingImages(true);
      void onRunImagePrompt(trimmed, selectedExecutionProfileId, imageDraft.images)
        .then((sent) => { if (sent) imageDraft.clear(); })
        .finally(() => setSendingImages(false));
      return;
    }
    onRunPrompt(trimmed, selectedExecutionProfileId);
  };

  const handleModeChange = (mode: LaunchMode) => {
    if (mode === launchMode) {
      return;
    }
    setLaunchMode(mode);
    if (mode === 'chat') {
      onArchitectureChange('single-chat');
      return;
    }

    const nextWorkflowId = resolveWorkflowSelection(selectedArchitectureId, lastWorkflowId, workflowOptions);
    if (!nextWorkflowId) {
      return;
    }
    setLastWorkflowId(nextWorkflowId);
    onArchitectureChange(nextWorkflowId);
  };

  const handleArchitectureSelection = (schemaId: string) => {
    setLastWorkflowId(schemaId);
    onArchitectureChange(schemaId);
  };

  return (
    <section className="flex min-h-full w-full justify-center px-4 py-6 lg:py-12" data-testid={`${testIdPrefix}-screen`}>
      <div className="flex w-full min-w-0 max-w-3xl flex-col gap-6">
        <header className="flex flex-col gap-1">
          <p className="text-xs font-medium text-muted">{heading}</p>
          <h2 className="text-2xl font-semibold tracking-tight text-base-content">What should we build today?</h2>
          <p className="text-sm text-muted">{subtitle}</p>
        </header>

        <div className="rounded-xl border border-base-300 bg-base-100 p-3 shadow-sm">
          <label htmlFor={`${testIdPrefix}-prompt-input`} className="sr-only">
            Prompt
          </label>
          <textarea
            id={`${testIdPrefix}-prompt-input`}
            aria-label="Prompt"
            className="textarea textarea-ghost min-h-28 w-full resize-none text-sm leading-6 focus:outline-none"
            value={prompt}
            onChange={(event) => {
              setPrompt(event.target.value);
              onDraftChange(event.target.value);
            }}
            onPaste={imageDraft.onPaste}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault();
                submitPrompt(prompt);
              }
            }}
            placeholder={launchMode === 'workflow' && activeArchitecture
              ? `Run prompt through ${activeArchitecture.label}`
              : `Ask ${activePersona?.label ?? 'Kalio'}...`}
            disabled={isBusy}
            data-testid={`${testIdPrefix}-prompt-input`}
          />
          {imageDraft.preview}
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-base-300/70 pt-3">
            <div className="inline-grid grid-cols-2 gap-1 rounded-lg bg-base-200 p-1" data-testid={`${testIdPrefix}-mode-switcher`}>
            {[
              { id: 'chat' as const, label: 'Chat mode', icon: MessageSquare, disabled: false },
              { id: 'workflow' as const, label: 'Workflow mode', icon: Workflow, disabled: workflowOptions.length === 0 },
            ].map((modeOption) => (
              <button
                key={modeOption.id}
                type="button"
                className={`btn btn-sm min-h-8 rounded-md border px-3 text-xs ${
                  launchMode === modeOption.id
                    ? 'border-primary/40 bg-primary/12 text-primary'
                    : 'border-transparent bg-transparent text-muted hover:border-base-300 hover:text-base-content/85'
                }`}
                onClick={() => handleModeChange(modeOption.id)}
                disabled={isBusy || modeOption.disabled}
                data-testid={`${testIdPrefix}-mode-${modeOption.id}`}
              >
                <modeOption.icon size={14} className="shrink-0" aria-hidden="true" />
                {modeOption.label}
              </button>
            ))}
            </div>
            <div className="flex flex-wrap items-center gap-2">
            {imageDraft.picker}
            <VoiceInputControl scope={voiceScope} draft={prompt} disabled={isBusy} onDraft={(text) => {
              setPrompt(text); onDraftChange(text);
            }} />
            {!voiceScope && <p role="alert">Local voice draft storage is unavailable.</p>}
            <button
              type="button"
              className="btn btn-primary btn-sm gap-2"
              onClick={() => submitPrompt(prompt)}
              disabled={isBusy || prompt.trim().length === 0 || !canRun || Boolean(blockReason && imageDraft.images.length)}
              data-testid={`${testIdPrefix}-run-prompt`}
            >
              <Play size={14} />
              Run
            </button>
            </div>
          </div>
          {prompt.trim() && !canRun && Boolean(executionProfiles?.length) && (
            <p className="mt-2 flex flex-wrap items-center justify-end gap-2 text-xs text-warning" role="status" data-testid={`${testIdPrefix}-provider-required`}>
              Choose a provider and model to run this.
              {!configurationOpen && (
                <button type="button" className="link lg:hidden" onClick={() => setConfigurationOpen(true)}>Show settings</button>
              )}
            </p>
          )}
        </div>

        <button
          type="button"
          className="btn btn-ghost btn-sm min-h-10 self-start gap-2 lg:hidden"
          aria-controls={`${testIdPrefix}-configuration`}
          aria-expanded={configurationOpen}
          onClick={() => setConfigurationOpen((open) => !open)}
        >
          Conversation settings
          <ChevronDown size={14} aria-hidden="true" className={configurationOpen ? 'rotate-180' : undefined} />
        </button>
        <div id={`${testIdPrefix}-configuration`} className={configurationOpen ? 'grid gap-4' : 'hidden gap-4 lg:grid'}>
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <div>
            {launchMode === 'chat' ? (
              <>
                <label htmlFor={`${testIdPrefix}-persona-select`} className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-base-content/70">
                  <UserRound size={14} className="shrink-0" aria-hidden="true" />
                  Persona
                </label>
                <PersonaCombobox
                  id={`${testIdPrefix}-persona-select`}
                  options={personaOptions}
                  value={selectedPersonaId}
                  onChange={onPersonaChange}
                  disabled={isBusy}
                  testId={`${testIdPrefix}-persona-select`}
                />
              </>
            ) : (
              <>
                <label htmlFor={`${testIdPrefix}-architecture-select`} className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-base-content/70">
                  <Workflow size={14} className="shrink-0" aria-hidden="true" />
                  Workflow
                </label>
                <select
                  id={`${testIdPrefix}-architecture-select`}
                  aria-label="Workflow"
                  className="select select-bordered select-sm w-full text-sm"
                  value={activeArchitecture?.id ?? workflowOptions[0]?.id ?? ''}
                  onChange={(event) => handleArchitectureSelection(event.target.value)}
                  disabled={isBusy || workflowOptions.length === 0}
                  data-testid={`${testIdPrefix}-architecture-select`}
                >
                  {workflowOptions.length === 0 ? (
                    <option value="">No workflows available</option>
                  ) : (
                    workflowOptions.map((schema) => (
                      <option key={schema.id} value={schema.id}>
                        {workflowUseCounts[schema.id] ? `${schema.label} · ${workflowUseCounts[schema.id]}×` : schema.label}
                      </option>
                    ))
                  )}
                </select>
              </>
            )}
            </div>
            <div>
            {onProjectChange ? (
              <>
                <ProjectPicker
                  value={projectId}
                  onChange={(project) => {
                    onProjectChange(project);
                    onProjectPathChange(project.path ?? '');
                  }}
                  disabled={isBusy}
                  testId={`${testIdPrefix}-project-picker`}
                />
                {projectId !== 'system:none' && <CodeIntelligenceQuickTrust projectId={projectId} />}
              </>
            ) : (
              <>
                <label htmlFor={`${testIdPrefix}-project-path-input`} className="mb-1.5 block text-xs font-medium text-base-content/70">
                  Project folder
                </label>
                <input
                  id={`${testIdPrefix}-project-path-input`}
                  aria-label="Project path"
                  className="input input-bordered input-sm w-full text-sm"
                  value={projectPath}
                  onChange={(event) => onProjectPathChange(event.target.value)}
                  disabled={isBusy}
                  data-testid={`${testIdPrefix}-project-path-input`}
                />
              </>
            )}
            </div>
          </div>
          {executionProfiles !== undefined && onExecutionProfileChange && (
            <div>
              <div className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-base-content/70">
                <Cpu size={14} className="shrink-0" aria-hidden="true" />
                Provider and model
              </div>
            <ExecutionProfileCombobox
              profiles={executionProfiles}
              value={selectedExecutionProfileId ?? ''}
              onChange={onExecutionProfileChange}
              disabled={isBusy}
              testId={`${testIdPrefix}-execution-profile`}
            />
            <p className="mt-1.5 text-xs text-muted">
              {recommendedProfile
                ? `${recommendedProfile.name} is recommended for this persona. Change it here for this conversation.`
                : 'Choose a connected runtime/provider and model for this conversation.'}
            </p>
            </div>
          )}
        </div>
        {executionProfiles !== undefined && executionProfiles.length === 0 && (
          <p className="text-xs text-warning" role="status">
            No execution provider is available. Connect Devin/Codex or add a provider in Settings before starting a chat.
          </p>
        )}

        <div className="flex flex-wrap gap-2">
          {WELCOME_PROMPTS.map(({ text: quickPrompt, icon: Icon }) => (
            <button
              key={quickPrompt}
              type="button"
              className="btn btn-sm btn-ghost border border-base-300/70 text-xs text-base-content/70 hover:border-primary/40 hover:text-primary"
              onClick={() => pickQuickPrompt(quickPrompt)}
              disabled={isBusy || imageDraft.images.length > 0}
            >
              <Icon size={14} className="shrink-0" aria-hidden="true" />
              {quickPrompt}
            </button>
          ))}
        </div>
        {error && (
          <p className="rounded-md border border-error/30 bg-error/10 px-3 py-2 text-xs text-error" data-testid={`${testIdPrefix}-send-error`}>
            {error}
          </p>
        )}
      </div>
    </section>
  );
}
