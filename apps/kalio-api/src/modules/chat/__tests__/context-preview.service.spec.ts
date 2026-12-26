import { describe, expect, it, vi } from 'vitest';
import { Test } from '@nestjs/testing';
import type { ChatMessage, ToolMeta } from '@kalio/types';
import { ContextPreviewService } from '../context-preview.service';
import { ContextAssemblyService } from '../context-assembly.service';
import { SessionManagerService } from '../session-manager.service';
import { SessionsService } from '../sessions.service';
import { ImageHydratorService } from '../image-hydrator.service';
import { MESSAGE_REPOSITORY } from '../chat.tokens';
import type { IMessageRepository } from '../interfaces/message-repository.interface';
import { CredentialsService } from '../../credentials/credentials.service';
import { RunJournalService } from '../run-journal.service';
import { PersonaService } from '../../persona/persona.service';
import { SkillsService } from '../../skills/skills.service';
import { ToolDispatchService } from '../tool-dispatch.service';
import { makeContextAssembly } from './llm-runtime-test-harness';

function makeRepo(messages: ChatMessage[] = []): IMessageRepository {
  return {
    ensureSession: vi.fn().mockResolvedValue(undefined),
    loadMessagesForTurn: vi.fn().mockResolvedValue([]),
    loadHistory: vi.fn().mockResolvedValue(messages),
    loadHistoryPage: vi.fn().mockResolvedValue({
      messages,
      totalCount: messages.length,
      hasMoreBefore: false,
      oldestLoadedMessageId: messages[0]?.id ?? null,
    }),
    saveMessage: vi.fn().mockResolvedValue(undefined),
  };
}

describe('ContextPreviewService', () => {
  it('builds provider-ready context preview with effective prompt, tools, history, and an unsaved draft', async () => {
    const toolMetas: ToolMeta[] = [
      { name: 'vfs_read', description: 'Read project files.', parameters: {}, requiresConfirmation: false },
    ];
    const repo = makeRepo([
      { id: 'u1', sessionId: 'sid', role: 'user', content: 'persisted question', createdAt: 1 },
      { id: 'a1', sessionId: 'sid', role: 'assistant', content: 'persisted answer', thinking: 'private reasoning', createdAt: 2 },
    ]);
    const moduleRef = await Test.createTestingModule({
      providers: [
        ContextPreviewService,
        {
          provide: ContextAssemblyService,
          useFactory: (personaService: PersonaService, skillsService: SkillsService, toolDispatch: ToolDispatchService) =>
            makeContextAssembly(personaService, toolDispatch, skillsService),
          inject: [PersonaService, SkillsService, ToolDispatchService],
        },
        SessionManagerService,
        { provide: RunJournalService, useValue: { getNonReplayableTurnIds: vi.fn().mockResolvedValue(new Set()) } },
        { provide: SessionsService, useValue: { get: vi.fn().mockResolvedValue({ id: 'sid', personaId: 'persona-1', title: 't', createdAt: 1, updatedAt: 1 }) } },
        { provide: MESSAGE_REPOSITORY, useValue: repo },
        { provide: ImageHydratorService, useValue: { hydrateHistory: vi.fn().mockResolvedValue([]) } },
        { provide: CredentialsService, useValue: { getContextWindowSize: vi.fn().mockResolvedValue(32000) } },
        {
          provide: PersonaService,
          useValue: {
            getSessionConfig: vi.fn().mockResolvedValue({
              systemPrompt: 'Persona base prompt.',
              model: 'mimo-v2.5',
              skillIds: ['skill-1'],
              allowedTools: [],
              mcpPolicy: 'allow_all',
              kv: {},
            }),
          },
        },
        {
          provide: SkillsService,
          useValue: {
            findByIds: vi.fn().mockResolvedValue([
              { id: 'skill-1', name: 'Architecture Discipline', description: 'Use the checklist.', prompt: 'Keep a delegation ledger.' },
            ]),
          },
        },
        { provide: ToolDispatchService, useValue: { getToolMetas: vi.fn().mockReturnValue(toolMetas) } },
      ],
    }).compile();

    const service = moduleRef.get(ContextPreviewService);
    const preview = await service.buildPreview('sid', {
      target: 'session',
      sessionId: 'sid',
      personaId: 'persona-1',
      draftUserMessage: 'draft question',
    });

    expect(repo.saveMessage).not.toHaveBeenCalled();
    expect(preview).toMatchObject({
      sessionId: 'sid',
      personaId: 'persona-1',
      model: 'mimo-v2.5',
      contextLimit: 32000,
      tools: toolMetas,
      compaction: {
        applied: false,
        unboundedMessageCount: 4,
        finalMessageCount: 4,
        safeTargetTokens: 25600,
      },
    });
    expect(preview.effectiveSystemPrompt).toContain('Persona base prompt.');
    expect(preview.effectiveSystemPrompt).toContain('Keep a delegation ledger.');
    expect(preview.effectiveSystemPrompt).toContain('## Available tools (1)');
    expect(preview.messages.map((message) => message.source)).toEqual(['system_prompt', 'history', 'history', 'draft']);
    expect(preview.messages.at(-1)).toMatchObject({ role: 'user', content: 'draft question', source: 'draft' });
    expect(preview.estimatedTokens.total).toBeGreaterThan(0);
    expect(preview.estimatedTokens.reasoning).toBeGreaterThan(0);
  });

  it('preserves and labels the latest draft when backend compaction removes older history', async () => {
    const repo = makeRepo([
      { id: 'u1', sessionId: 'sid', role: 'user', content: 'kept persisted question ' + 'x'.repeat(700), createdAt: 1 },
      { id: 'u2', sessionId: 'sid', role: 'user', content: 'second persisted question ' + 'y'.repeat(700), createdAt: 2 },
    ]);
    const moduleRef = await Test.createTestingModule({
      providers: [
        ContextPreviewService,
        {
          provide: ContextAssemblyService,
          useFactory: (personaService: PersonaService, skillsService: SkillsService, toolDispatch: ToolDispatchService) =>
            makeContextAssembly(personaService, toolDispatch, skillsService),
          inject: [PersonaService, SkillsService, ToolDispatchService],
        },
        SessionManagerService,
        { provide: RunJournalService, useValue: { getNonReplayableTurnIds: vi.fn().mockResolvedValue(new Set()) } },
        { provide: SessionsService, useValue: { get: vi.fn().mockResolvedValue({ id: 'sid', personaId: 'persona-1', title: 't', createdAt: 1, updatedAt: 1 }) } },
        { provide: MESSAGE_REPOSITORY, useValue: repo },
        { provide: ImageHydratorService, useValue: { hydrateHistory: vi.fn().mockResolvedValue([]) } },
        { provide: CredentialsService, useValue: { getContextWindowSize: vi.fn().mockResolvedValue(512) } },
        {
          provide: PersonaService,
          useValue: {
            getSessionConfig: vi.fn().mockResolvedValue({
              systemPrompt: 'Persona base prompt.',
              model: 'mimo-v2.5',
              skillIds: [],
              allowedTools: [],
              mcpPolicy: 'allow_all',
              kv: {},
            }),
          },
        },
        { provide: SkillsService, useValue: { findByIds: vi.fn().mockResolvedValue([]) } },
        { provide: ToolDispatchService, useValue: { getToolMetas: vi.fn().mockReturnValue([]) } },
      ],
    }).compile();

    const service = moduleRef.get(ContextPreviewService);
    const preview = await service.buildPreview('sid', {
      target: 'session',
      sessionId: 'sid',
      personaId: 'persona-1',
      draftUserMessage: 'draft that may be removed ' + 'z'.repeat(700),
    });

    expect(preview.compaction.applied).toBe(true);
    expect(preview.messages.some((message) => typeof message.content === 'string' && message.content.startsWith('draft that may be removed') && message.source === 'draft')).toBe(true);
    expect(preview.messages.some((message) => message.source === 'history' && message.role === 'user')).toBe(false);
    expect(preview.estimatedTokens.total).toBeLessThanOrEqual(preview.compaction.safeTargetTokens);

    moduleRef.get(CredentialsService).getContextWindowSize = vi.fn().mockResolvedValue(1);
    await expect(service.buildPreview('sid', {
      target: 'session', sessionId: 'sid', personaId: 'persona-1',
      draftUserMessage: 'draft that cannot fit ' + 'z'.repeat(700),
    })).rejects.toMatchObject({ response: { code: 'ACTIVE_TURN_CONTEXT_BUDGET_EXCEEDED' } });
  });

  it('rejects with a 422 when the system prompt and draft alone exceed the safe context budget', async () => {
    const repo = makeRepo([
      { id: 'u1', sessionId: 'sid', role: 'user', content: 'older persisted question', createdAt: 1 },
    ]);
    const moduleRef = await Test.createTestingModule({
      providers: [
        ContextPreviewService,
        {
          provide: ContextAssemblyService,
          useFactory: (personaService: PersonaService, skillsService: SkillsService, toolDispatch: ToolDispatchService) =>
            makeContextAssembly(personaService, toolDispatch, skillsService),
          inject: [PersonaService, SkillsService, ToolDispatchService],
        },
        SessionManagerService,
        { provide: RunJournalService, useValue: { getNonReplayableTurnIds: vi.fn().mockResolvedValue(new Set()) } },
        { provide: SessionsService, useValue: { get: vi.fn().mockResolvedValue({ id: 'sid', personaId: 'persona-1', title: 't', createdAt: 1, updatedAt: 1 }) } },
        { provide: MESSAGE_REPOSITORY, useValue: repo },
        { provide: ImageHydratorService, useValue: { hydrateHistory: vi.fn().mockResolvedValue([]) } },
        // The safe target never drops below 256 tokens, so a 1-token window cannot fit the active turn.
        { provide: CredentialsService, useValue: { getContextWindowSize: vi.fn().mockResolvedValue(1) } },
        {
          provide: PersonaService,
          useValue: {
            getSessionConfig: vi.fn().mockResolvedValue({
              systemPrompt: 'Persona base prompt.',
              model: 'mimo-v2.5',
              skillIds: [],
              allowedTools: [],
              mcpPolicy: 'allow_all',
              kv: {},
            }),
          },
        },
        { provide: SkillsService, useValue: { findByIds: vi.fn().mockResolvedValue([]) } },
        { provide: ToolDispatchService, useValue: { getToolMetas: vi.fn().mockReturnValue([]) } },
      ],
    }).compile();

    const service = moduleRef.get(ContextPreviewService);
    await expect(service.buildPreview('sid', {
      target: 'session',
      sessionId: 'sid',
      personaId: 'persona-1',
      draftUserMessage: 'draft that cannot be discarded ' + 'z'.repeat(2_000),
    })).rejects.toMatchObject({ response: { code: 'ACTIVE_TURN_CONTEXT_BUDGET_EXCEEDED' } });
  });
  it('marks compaction as applied when fallback truncation edits a message in place', async () => {
    const repo = makeRepo([
      { id: 'u1', sessionId: 'sid', role: 'user', content: 'kept user question', createdAt: 1 },
      { id: 'a1', sessionId: 'sid', role: 'assistant', content: 'a'.repeat(12_000), createdAt: 2 },
    ]);
    const moduleRef = await Test.createTestingModule({
      providers: [
        ContextPreviewService,
        {
          provide: ContextAssemblyService,
          useFactory: (personaService: PersonaService, skillsService: SkillsService, toolDispatch: ToolDispatchService) =>
            makeContextAssembly(personaService, toolDispatch, skillsService),
          inject: [PersonaService, SkillsService, ToolDispatchService],
        },
        SessionManagerService,
        { provide: RunJournalService, useValue: { getNonReplayableTurnIds: vi.fn().mockResolvedValue(new Set()) } },
        { provide: SessionsService, useValue: { get: vi.fn().mockResolvedValue({ id: 'sid', personaId: 'persona-1', title: 't', createdAt: 1, updatedAt: 1 }) } },
        { provide: MESSAGE_REPOSITORY, useValue: repo },
        { provide: ImageHydratorService, useValue: { hydrateHistory: vi.fn().mockResolvedValue([]) } },
        { provide: CredentialsService, useValue: { getContextWindowSize: vi.fn().mockResolvedValue(2_000) } },
        {
          provide: PersonaService,
          useValue: {
            getSessionConfig: vi.fn().mockResolvedValue({
              systemPrompt: 'Persona base prompt.',
              model: 'mimo-v2.5',
              skillIds: [],
              allowedTools: [],
              mcpPolicy: 'allow_all',
              kv: {},
            }),
          },
        },
        { provide: SkillsService, useValue: { findByIds: vi.fn().mockResolvedValue([]) } },
        { provide: ToolDispatchService, useValue: { getToolMetas: vi.fn().mockReturnValue([]) } },
      ],
    }).compile();

    const service = moduleRef.get(ContextPreviewService);
    const preview = await service.buildPreview('sid', {
      target: 'session',
      sessionId: 'sid',
      personaId: 'persona-1',
    });

    expect(preview.compaction.applied).toBe(true);
    expect(preview.compaction.unboundedMessageCount).toBe(3);
    expect(preview.compaction.finalMessageCount).toBe(3);
    expect(preview.messages.some((message) => message.role === 'user' && message.content === 'kept user question')).toBe(true);
    expect(preview.messages.some((message) => message.role === 'assistant' && typeof message.content === 'string' && message.content.includes('[truncated '))).toBe(true);
  });

  it('builds a runtime-target preview without requiring an existing session', async () => {
    const toolMetas: ToolMeta[] = [
      { name: 'vfs_read', description: 'Read project files.', parameters: {}, requiresConfirmation: false },
    ];
    const repo = makeRepo([]);
    const sessions = { get: vi.fn() };
    const moduleRef = await Test.createTestingModule({
      providers: [
        ContextPreviewService,
        {
          provide: ContextAssemblyService,
          useFactory: (personaService: PersonaService, skillsService: SkillsService, toolDispatch: ToolDispatchService) =>
            makeContextAssembly(personaService, toolDispatch, skillsService),
          inject: [PersonaService, SkillsService, ToolDispatchService],
        },
        SessionManagerService,
        { provide: RunJournalService, useValue: { getNonReplayableTurnIds: vi.fn().mockResolvedValue(new Set()) } },
        { provide: SessionsService, useValue: sessions },
        { provide: MESSAGE_REPOSITORY, useValue: repo },
        { provide: ImageHydratorService, useValue: { hydrateHistory: vi.fn().mockResolvedValue([]) } },
        { provide: CredentialsService, useValue: { getContextWindowSize: vi.fn().mockResolvedValue(32000) } },
        {
          provide: PersonaService,
          useValue: {
            getSessionConfig: vi.fn().mockResolvedValue({
              systemPrompt: 'Runtime preview prompt.',
              model: 'mimo-v2.5',
              skillIds: [],
              allowedTools: [],
              mcpPolicy: 'allow_all',
              kv: {},
            }),
          },
        },
        { provide: SkillsService, useValue: { findByIds: vi.fn().mockResolvedValue([]) } },
        { provide: ToolDispatchService, useValue: { getToolMetas: vi.fn().mockReturnValue(toolMetas) } },
      ],
    }).compile();

    const service = moduleRef.get(ContextPreviewService);
    const preview = await service.buildPreview('runtime-preview', {
      target: 'runtime',
      personaId: 'persona-runtime',
      runtimeContext: {
        runtimeKind: 'chat',
        systemPromptProfile: 'default-chat',
      },
      draftUserMessage: 'runtime draft',
    });

    expect(sessions.get).not.toHaveBeenCalled();
    expect(preview.sessionId).toBe('runtime-preview');
    expect(preview.personaId).toBe('persona-runtime');
    expect(preview.runtimeProfileSource).toBe('request');
    expect(preview.messages.at(-1)).toMatchObject({ role: 'user', content: 'runtime draft', source: 'draft' });
  });

  it('loads preview history from the workflow host session when runtime context provides historySessionId', async () => {
    const loadHistory = vi.fn(async (sessionId: string): Promise<ChatMessage[]> => {
        if (sessionId === 'host-session') {
          return [
            { id: 'u1', sessionId: 'host-session', role: 'user' as const, content: 'Host objective', createdAt: 1 },
            { id: 'a1', sessionId: 'host-session', role: 'assistant' as const, content: 'Host answer', createdAt: 2 },
          ];
        }
        if (sessionId === 'branch-session') {
          return [
            { id: 'u2', sessionId: 'branch-session', role: 'user' as const, content: 'Branch follow-up', createdAt: 3 },
          ];
        }
        return [];
      });
    const repo: IMessageRepository = {
      ensureSession: vi.fn().mockResolvedValue(undefined),
      loadMessagesForTurn: vi.fn().mockResolvedValue([]),
      loadHistory,
      loadHistoryPage: vi.fn(async (sessionId: string) => {
        const messages = await loadHistory(sessionId);
        return {
          messages,
          totalCount: messages.length,
          hasMoreBefore: false,
          oldestLoadedMessageId: messages[0]?.id ?? null,
        };
      }),
      saveMessage: vi.fn().mockResolvedValue(undefined),
    };
    const moduleRef = await Test.createTestingModule({
      providers: [
        ContextPreviewService,
        {
          provide: ContextAssemblyService,
          useFactory: (personaService: PersonaService, skillsService: SkillsService, toolDispatch: ToolDispatchService) =>
            makeContextAssembly(personaService, toolDispatch, skillsService),
          inject: [PersonaService, SkillsService, ToolDispatchService],
        },
        SessionManagerService,
        { provide: RunJournalService, useValue: { getNonReplayableTurnIds: vi.fn().mockResolvedValue(new Set()) } },
        { provide: SessionsService, useValue: { get: vi.fn().mockResolvedValue({ id: 'branch-session', personaId: 'persona-1', title: 'Branch', createdAt: 1, updatedAt: 1 }) } },
        { provide: MESSAGE_REPOSITORY, useValue: repo },
        { provide: ImageHydratorService, useValue: { hydrateHistory: vi.fn().mockResolvedValue([]) } },
        { provide: CredentialsService, useValue: { getContextWindowSize: vi.fn().mockResolvedValue(32000) } },
        {
          provide: PersonaService,
          useValue: {
            getSessionConfig: vi.fn().mockResolvedValue({
              systemPrompt: 'Workflow preview prompt.',
              model: 'mimo-v2.5',
              skillIds: [],
              allowedTools: [],
              mcpPolicy: 'allow_all',
              kv: {},
            }),
          },
        },
        { provide: SkillsService, useValue: { findByIds: vi.fn().mockResolvedValue([]) } },
        { provide: ToolDispatchService, useValue: { getToolMetas: vi.fn().mockReturnValue([]) } },
      ],
    }).compile();

    const service = moduleRef.get(ContextPreviewService);
    const preview = await service.buildPreview('branch-session', {
      target: 'runtime',
      personaId: 'persona-1',
      runtimeContext: {
        runtimeKind: 'agent-flow-branch',
        architectureContext: {
          historySessionId: 'host-session',
        },
      },
      draftUserMessage: 'Draft branch request',
    });

    expect(repo.loadHistory).toHaveBeenNthCalledWith(1, 'host-session');
    expect(repo.loadHistory).toHaveBeenNthCalledWith(2, 'branch-session');
    expect(preview.messages.map((message) => [message.role, message.content, message.source])).toEqual([
      ['system', expect.any(String), 'system_prompt'],
      ['user', 'Host objective', 'history'],
      ['assistant', 'Host answer', 'history'],
      ['user', 'Branch follow-up', 'history'],
      ['user', 'Draft branch request', 'draft'],
    ]);
  });
});
