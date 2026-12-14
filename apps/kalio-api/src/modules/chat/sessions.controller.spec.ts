import { describe, it, expect, vi, beforeEach } from 'vitest';
import { SessionsController } from './sessions.controller';
import type { ChatSession, ChatMessage, RuntimeWatchTarget, SessionRuntimeContext } from '@kalio/types';
import { isWorkflowChildRuntimeContext } from '../../common/utils/workflow-child-session.util';
import { readPendingRAAppLaunchInputs } from './raapp-launch-intent';

const mockSession: ChatSession = {
  id: 'sess-1',
  personaId: 'persona-1',
  title: 'Test Session',
  createdAt: Date.now(),
  updatedAt: Date.now(),
};

const mockMessage: ChatMessage = {
  id: 'msg-1',
  sessionId: 'sess-1',
  role: 'user',
  content: 'Hello',
  createdAt: Date.now(),
};

function makeService() {
  return {
    list: vi.fn().mockResolvedValue([mockSession]),
    listChildren: vi.fn().mockResolvedValue([mockSession]),
    get: vi.fn().mockResolvedValue(mockSession),
    create: vi.fn().mockResolvedValue(mockSession),
    getMessages: vi.fn().mockResolvedValue([mockMessage]),
    getMessagePage: vi.fn().mockResolvedValue({
      messages: [mockMessage],
      totalCount: 12,
      hasMoreBefore: true,
      oldestLoadedMessageId: 'msg-1',
    }),
    delete: vi.fn().mockResolvedValue(undefined),
    archive: vi.fn().mockResolvedValue(undefined),
    restore: vi.fn().mockResolvedValue(undefined),
    update: vi.fn().mockResolvedValue(undefined),
    assignProject: vi.fn().mockResolvedValue({ id: 'sess-1', projectId: 'project-1' }),
    generateTitle: vi.fn().mockResolvedValue({ title: 'Generated Title' }),
  };
}

function makeRunJournal() {
  return {
    getCurrentRun: vi.fn().mockResolvedValue(null),
    getHistoryTurns: vi.fn().mockResolvedValue([]),
  };
}

function makeContextPreviewService() {
  return {
    buildPreview: vi.fn().mockResolvedValue({
      sessionId: 'sess-1',
      personaId: 'persona-1',
      model: 'test-model',
      contextLimit: 32000,
      estimatedTokens: {
        total: 12,
        systemPrompt: 2,
        tools: 1,
        history: 9,
        images: 0,
        reasoning: 0,
      },
      compaction: {
        applied: false,
        unboundedMessageCount: 2,
        finalMessageCount: 2,
        safeTargetTokens: 25600,
      },
      effectiveSystemPrompt: 'system',
      tools: [],
      messages: [],
    }),
  };
}

function makeRuntimeStop() {
  const stopSessionTree = vi.fn().mockResolvedValue({
    rootSessionId: 'sess-1', sessionIds: ['sess-1'], directChildIdsBySessionId: {},
    descendantIdsBySessionId: {}, childSessionsById: {},
  });
  return {
    stopSessionTree,
    withStoppedTree: vi.fn(async (id: string, action: (tree: Awaited<ReturnType<typeof stopSessionTree>>) => Promise<void>) => {
      await action(await stopSessionTree(id));
    }),
  };
}

function makeRuntimeWatchlist() {
  const targets: RuntimeWatchTarget[] = [
    { sessionId: 'sess-1', reasons: ['active'] },
  ];
  return {
    list: vi.fn().mockResolvedValue(targets),
  };
}

describe('SessionsController', () => {
  let controller: SessionsController;
  let svc: ReturnType<typeof makeService>;
  let runJournal: ReturnType<typeof makeRunJournal>;
  let contextPreview: ReturnType<typeof makeContextPreviewService>;
  let runtimeWatchlist: ReturnType<typeof makeRuntimeWatchlist>;
  let runtimeStop: ReturnType<typeof makeRuntimeStop>;

  beforeEach(() => {
    svc = makeService();
    runJournal = makeRunJournal();
    contextPreview = makeContextPreviewService();
    runtimeWatchlist = makeRuntimeWatchlist();
    runtimeStop = makeRuntimeStop();
    controller = new SessionsController(
      svc as never,
      runJournal as never,
      contextPreview as never,
      runtimeWatchlist as never,
      runtimeStop as never,
    );
  });

  describe('list()', () => {
    it('reads only bounded valid turn IDs in the exact session', async () => {
      await controller.getHistoryRuns('sess-1', 'valid-1,../other,,valid_2');
      expect(runJournal.getHistoryTurns).toHaveBeenCalledWith('sess-1', ['valid-1', 'valid_2']);
      await controller.getHistoryRuns('sess-1', Array.from({ length: 110 }, (_, i) => `turn-${i}`).join(','));
      expect(runJournal.getHistoryTurns.mock.calls[1][1]).toHaveLength(100);
    });
    it('returns all sessions', async () => {
      const result = await controller.list();
      expect(svc.list).toHaveBeenCalledWith({ includeArchived: false });
      expect(result).toEqual([mockSession]);
    });

    it('passes includeArchived through to the service', async () => {
      await controller.list('true');
      expect(svc.list).toHaveBeenCalledWith({ includeArchived: true });
    });

    it('passes explicit session list limit through to the service', async () => {
      await controller.list(undefined, '75');
      expect(svc.list).toHaveBeenCalledWith({ includeArchived: false, limit: 75 });
    });
  });

  describe('create()', () => {
    it('creates a session with dto', async () => {
      const dto = { personaId: 'persona-1', title: 'New Session' };
      const result = await controller.create(dto);
      expect(svc.create).toHaveBeenCalledWith(dto);
      expect(result).toEqual(mockSession);
    });
  });

  describe('listRuntimeWatchTargets()', () => {
    it('returns the minimal runtime watchlist for replay hydration', async () => {
      const result = await controller.listRuntimeWatchTargets();
      expect(runtimeWatchlist.list).toHaveBeenCalledWith();
      expect(result).toEqual([{ sessionId: 'sess-1', reasons: ['active'] }]);
    });
  });

  describe('listChildren()', () => {
    it('returns only children for the requested parent session', async () => {
      const result = await controller.listChildren('parent-session');
      expect(svc.listChildren).toHaveBeenCalledWith('parent-session');
      expect(result).toEqual([mockSession]);
    });
  });

  describe('get()', () => {
    it('returns a single session by id without listing the full session history', async () => {
      const result = await controller.get('sess-1');
      expect(svc.get).toHaveBeenCalledWith('sess-1');
      expect(svc.list).not.toHaveBeenCalled();
      expect(result).toEqual(mockSession);
    });
  });

  describe('getMessages()', () => {
    it('preserves full-history behavior when pagination is not requested', async () => {
      const response = {
        setHeader: vi.fn(),
      };

      const result = await controller.getMessages('sess-1', response as never);

      expect(svc.getMessages).toHaveBeenCalledWith('sess-1');
      expect(svc.getMessagePage).not.toHaveBeenCalled();
      expect(response.setHeader).toHaveBeenCalledWith('x-kalio-history-total-count', '1');
      expect(response.setHeader).toHaveBeenCalledWith('x-kalio-history-has-more-before', '0');
      expect(response.setHeader).toHaveBeenCalledWith('x-kalio-history-oldest-loaded-id', 'msg-1');
      expect(result).toEqual([mockMessage]);
    });

    it('returns a lightweight paged history window for a session', async () => {
      const response = {
        setHeader: vi.fn(),
      };

      const result = await controller.getMessages('sess-1', response as never, '40', 'msg-20');

      expect(svc.getMessagePage).toHaveBeenCalledWith('sess-1', { limit: 40, beforeMessageId: 'msg-20' });
      expect(response.setHeader).toHaveBeenCalledWith('x-kalio-history-total-count', '12');
      expect(response.setHeader).toHaveBeenCalledWith('x-kalio-history-has-more-before', '1');
      expect(response.setHeader).toHaveBeenCalledWith('x-kalio-history-oldest-loaded-id', 'msg-1');
      expect(result).toEqual([mockMessage]);
    });
  });

  describe('getCurrentRun()', () => {
    it('returns current run for a session', async () => {
      runJournal.getCurrentRun.mockResolvedValueOnce({
        id: 'run-1',
        sessionId: 'sess-1',
        turnId: 'turn-1',
        phase: 'llm_streaming',
        status: 'interrupted_needs_retry',
        retryCount: 0,
        safeResume: true,
        startedAt: 1,
        updatedAt: 2,
        lastHeartbeatAt: 2,
      });

      const result = await controller.getCurrentRun('sess-1');

      expect(runJournal.getCurrentRun).toHaveBeenCalledWith('sess-1');
      expect(result).toMatchObject({ id: 'run-1', safeResume: true });
    });
  });

  describe('getContextPreview()', () => {
    it('delegates preview building to context preview service', async () => {
      const request = { personaId: 'persona-1', draftUserMessage: 'draft' };
      const result = await controller.getContextPreview('sess-1', request);

      expect(contextPreview.buildPreview).toHaveBeenCalledWith('sess-1', {
        ...request,
        target: 'session',
        sessionId: 'sess-1',
      });
      expect(result.sessionId).toBe('sess-1');
    });
  });

  describe('delete()', () => {
    it('stops the runtime tree before deleting a session', async () => {
      await controller.delete('sess-1');

      expect(runtimeStop.stopSessionTree).toHaveBeenCalledWith('sess-1');
      expect(svc.delete).toHaveBeenCalledWith('sess-1');
      expect(runtimeStop.stopSessionTree.mock.invocationCallOrder[0]).toBeLessThan(
        svc.delete.mock.invocationCallOrder[0],
      );
    });

    it('deletes descendants before deleting the root session', async () => {
      runtimeStop.stopSessionTree.mockResolvedValueOnce({
        rootSessionId: 'sess-1',
        sessionIds: ['sess-1', 'child-1', 'grandchild-1'],
        directChildIdsBySessionId: {
          'sess-1': ['child-1'],
          'child-1': ['grandchild-1'],
          'grandchild-1': [],
        },
        descendantIdsBySessionId: {
          'sess-1': ['child-1', 'grandchild-1'],
          'child-1': ['grandchild-1'],
          'grandchild-1': [],
        },
        childSessionsById: {
          'child-1': { ...mockSession, id: 'child-1', parentSessionId: 'sess-1' },
          'grandchild-1': { ...mockSession, id: 'grandchild-1', parentSessionId: 'child-1' },
        },
      });

      await controller.delete('sess-1');

      expect(svc.delete).toHaveBeenNthCalledWith(1, 'grandchild-1');
      expect(svc.delete).toHaveBeenNthCalledWith(2, 'child-1');
      expect(svc.delete).toHaveBeenNthCalledWith(3, 'sess-1');
    });
  });

  describe('archive()', () => {
    it('archives a session without hard deletion', async () => {
      await controller.archive('sess-1');
      expect(svc.archive).toHaveBeenCalledWith('sess-1');
    });
  });

  describe('restore()', () => {
    it('restores an archived session', async () => {
      await controller.restore('sess-1');
      expect(svc.restore).toHaveBeenCalledWith('sess-1');
    });
  });

  describe('RA-App launch inputs public boundary', () => {
    for (const method of ['create', 'update'] as const) {
      it(`${method} preserves exact serialized inputs while stripping private keys`, async () => {
        const inputs = ' { "question": "Choose?", "options": ["Yes", "No"] } ';
        const runtimeContext = {
          runtimeKind: 'chat' as const,
          explicitToolNames: ['terminal_spawn'],
          architectureContext: {
            raAppLaunchId: 'qa-interactive',
            raAppLaunchName: 'Interactive Q&A',
            raAppLaunchSource: 'raapp_manager',
            raAppLaunchInputs: inputs,
            launchAllowedToolNames: ['terminal_spawn'],
            privateControl: 'must not survive',
          },
        };
        if (method === 'create') await controller.create({ personaId: 'ra-apps', runtimeContext });
        else await controller.update('sess-1', { runtimeContext });
        const expected = { runtimeContext: { runtimeKind: 'chat', architectureContext: {
          raAppLaunchId: 'qa-interactive', raAppLaunchName: 'Interactive Q&A',
          raAppLaunchSource: 'raapp_manager', raAppLaunchInputs: inputs,
        } } };
        if (method === 'create') expect(svc.create).toHaveBeenCalledWith({ personaId: 'ra-apps', ...expected });
        else expect(svc.update).toHaveBeenCalledWith('sess-1', expected);
        expect(readPendingRAAppLaunchInputs(runtimeContext)).toEqual({ question: 'Choose?', options: ['Yes', 'No'] });
      });
    }

    it.each([undefined, null, 42, {}, [], '', '   '])('strips non-string/blank launch inputs: %j', async (value) => {
      await controller.create({ personaId: 'ra-apps', runtimeContext: { runtimeKind: 'chat', architectureContext: {
        raAppLaunchId: 'qa-interactive', raAppLaunchInputs: value,
      } } });
      expect(svc.create).toHaveBeenCalledWith({ personaId: 'ra-apps', runtimeContext: { runtimeKind: 'chat', architectureContext: {
        raAppLaunchId: 'qa-interactive',
      } } });
    });

    it.each(['{broken}', '[]', 'null', '42'])('retains string policy but the existing input reader rejects invalid serialized objects: %s', async (raw) => {
      await controller.create({ personaId: 'ra-apps', runtimeContext: { runtimeKind: 'chat', architectureContext: {
        raAppLaunchInputs: raw,
      } } });
      expect(svc.create).toHaveBeenCalledWith({ personaId: 'ra-apps', runtimeContext: { runtimeKind: 'chat', architectureContext: {
        raAppLaunchInputs: raw,
      } } });
      expect(readPendingRAAppLaunchInputs({ runtimeKind: 'chat', architectureContext: { raAppLaunchInputs: raw } })).toBeUndefined();
    });
  });

  describe('update()', () => {
    it('updates a session title', async () => {
      await controller.update('sess-1', { title: 'New Title' });
      expect(svc.update).toHaveBeenCalledWith('sess-1', { title: 'New Title' });
    });

    it('updates a session personaId', async () => {
      await controller.update('sess-1', { personaId: 'builder' });
      expect(svc.update).toHaveBeenCalledWith('sess-1', { personaId: 'builder' });
    });

    it('updates a session runtimeContext', async () => {
      const runtimeContext = {
        runtimeKind: 'chat' as const,
        architectureContext: {
          projectPath: 'C:\\Projekty\\kalio-forever',
          executionCwd: 'C:\\Projekty\\kalio-forever',
        },
      };

      await controller.update('sess-1', { runtimeContext });

      expect(svc.update).toHaveBeenCalledWith('sess-1', { runtimeContext });
    });

    it('strips unsafe runtimeContext fields from public updates', async () => {
      await controller.update('sess-1', {
        runtimeContext: {
          runtimeKind: 'agent-flow-branch',
          explicitToolNames: ['fs_read', 'terminal_spawn'],
          architectureSlotPolicy: { allowedToolNames: ['fs_read'] },
          architectureContext: {
            projectPath: 'C:\\Projekty\\kalio-forever',
            executionCwd: 'C:\\Projekty\\kalio-forever',
            schemaId: 'strategic-decision-council',
            schemaName: 'Strategic Decision Council',
            displayLabel: 'Strategic Decision Council',
            launchAllowedToolNames: ['fs_read'],
          },
        },
      });

      expect(svc.update).toHaveBeenCalledWith('sess-1', {
        runtimeContext: {
          runtimeKind: 'chat',
          architectureContext: {
            projectPath: 'C:\\Projekty\\kalio-forever',
            executionCwd: 'C:\\Projekty\\kalio-forever',
            schemaId: 'strategic-decision-council',
            schemaName: 'Strategic Decision Council',
            displayLabel: 'Strategic Decision Council',
          },
        },
      });
    });

    it('T-17 judge condition 2: a public write cannot turn a host into a workflow child', async () => {
      const forged = {
        runtimeKind: 'agent-flow-branch', architectureSlotId: 'designer',
        architectureContext: { architectureRunId: 'run-1', roleSlotId: 'designer', sessionSurface: 'conversation-branch', schemaId: 'lab' },
      } as SessionRuntimeContext;
      await controller.update('host-1', { runtimeContext: forged });
      await controller.create({ title: 'Host', personaId: 'default', runtimeContext: forged });
      const stored = [svc.update.mock.calls.at(-1)?.[1].runtimeContext, svc.create.mock.calls.at(-1)?.[0].runtimeContext];
      for (const runtimeContext of stored) {
        expect(runtimeContext).toEqual({ runtimeKind: 'chat', architectureContext: { schemaId: 'lab' } });
        expect(isWorkflowChildRuntimeContext(runtimeContext)).toBe(false);
      }
    });
  });

  describe('assignProject()', () => {
    it('delegates project assignment to the session service', async () => {
      const result = await controller.assignProject('sess-1', { projectId: 'project-1' });

      expect(svc.assignProject).toHaveBeenCalledWith('sess-1', { projectId: 'project-1' });
      expect(result).toEqual({ id: 'sess-1', projectId: 'project-1' });
    });
  });

  describe('generateTitle()', () => {
    it('returns generated title', async () => {
      const result = await controller.generateTitle('sess-1');
      expect(svc.generateTitle).toHaveBeenCalledWith('sess-1');
      expect(result).toEqual({ title: 'Generated Title' });
    });
  });
});
