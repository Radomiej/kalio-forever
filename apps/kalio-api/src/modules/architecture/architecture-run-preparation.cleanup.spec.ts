import { describe, expect, it, vi } from 'vitest';
import { NotFoundException } from '@nestjs/common';
import type { CreateSessionDto } from '@kalio/types';
import type { SessionsService } from '../chat/sessions.service';
import { ArchitectureRegistryService } from './architecture-registry.service';
import { ArchitectureRunPreparationService } from './architecture-run-preparation.service';

function fixture(options: {
  create?: (id: string, dto: CreateSessionDto) => Promise<void>;
  attach?: () => Promise<void>;
} = {}) {
  const rows = new Set(['existing-host']);
  const sessions = {
    get: vi.fn(async () => ({ id: 'existing-host' })),
    createWithId: vi.fn(async (id: string, dto: CreateSessionDto) => {
      await options.create?.(id, dto);
      rows.add(id);
    }),
    delete: vi.fn(async (id: string) => {
      if (!rows.delete(id)) throw new NotFoundException();
    }),
  };
  const service = new ArchitectureRunPreparationService(
    new ArchitectureRegistryService(), sessions as unknown as SessionsService,
    undefined, undefined, { attach: options.attach ?? vi.fn(async () => undefined) },
  );
  const prepare = () => service.prepareRun({
    schemaId: 'strategic-decision-council', prompt: 'Task',
    context: { parentSessionId: 'existing-host' },
  }, 'running');
  return { rows, sessions, prepare };
}

describe('architecture preparation compensation', () => {
  it.each(['PERSONA_NOT_FOUND', 'PROFILE_DISABLED', 'GOAL_PROFILE_MISMATCH'])(
    'removes only newly allocated sessions after later-slot admission fails: %s', async (code) => {
      let child = 0;
      const state = fixture({ create: async (_id, dto) => {
        if (dto.kind === 'subagent' && ++child === 2) throw new Error(code);
      } });
      await expect(state.prepare()).rejects.toThrow(code);
      expect(child).toBeGreaterThan(2);
      expect([...state.rows]).toEqual(['existing-host']);
      expect(state.sessions.delete).not.toHaveBeenCalledWith('existing-host');
    },
  );

  it('awaits a late successful sibling before deleting children then root', async () => {
    let release!: () => void;
    let child = 0;
    const state = fixture({ create: async (_id, dto) => {
      if (dto.kind !== 'subagent') return;
      if (++child === 1) throw new Error('ADMISSION_FAILED');
      if (child === 2) await new Promise<void>(resolve => { release = resolve; });
    } });
    const preparing = state.prepare();
    const rejected = expect(preparing).rejects.toThrow('ADMISSION_FAILED');
    await vi.waitFor(() => expect(child).toBeGreaterThan(2));
    expect(state.sessions.delete).not.toHaveBeenCalled();
    release();
    await rejected;
    expect([...state.rows]).toEqual(['existing-host']);
    expect(state.sessions.delete.mock.calls.at(-1)?.[0]).toMatch(/-root$/);
  });

  it('compensates the complete tree when Goal admission rejects', async () => {
    const state = fixture({ attach: async () => { throw new Error('GOAL_ADMISSION_FAILED'); } });
    await expect(state.prepare()).rejects.toThrow('GOAL_ADMISSION_FAILED');
    expect([...state.rows]).toEqual(['existing-host']);
  });

  it('retains the complete tree on successful admission', async () => {
    const state = fixture();
    const result = await state.prepare();
    expect(result.run.rootSessionId).toBeDefined();
    expect(state.rows.has(result.run.rootSessionId!)).toBe(true);
    expect(Object.values(result.run.branchSessionIds ?? {}).every(id => state.rows.has(id))).toBe(true);
    expect(state.sessions.delete).not.toHaveBeenCalled();
  });

  it.each(['root', 'child'])('also removes a %s inserted before creation reports an error', async target => {
    let injected = false;
    const state = fixture({ create: async (id, dto) => {
      if (!injected && (target === 'root' ? dto.kind !== 'subagent' : dto.kind === 'subagent')) {
        injected = true;
        state.rows.add(id);
        throw new Error('POST_INSERT_EVENT_FAILED');
      }
    } });
    await expect(state.prepare()).rejects.toThrow('POST_INSERT_EVENT_FAILED');
    expect([...state.rows]).toEqual(['existing-host']);
  });

  it('continues cleanup after a deletion error and exposes both causes', async () => {
    const originalError = new Error('GOAL_ADMISSION_FAILED');
    const cleanupError = new Error('DELETE_FAILED');
    const state = fixture({ attach: async () => { throw originalError; } });
    const original = state.sessions.delete.getMockImplementation()!;
    state.sessions.delete.mockImplementationOnce(async () => { throw cleanupError; }).mockImplementation(original);
    const error = await state.prepare().catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(AggregateError);
    expect((error as AggregateError).errors).toEqual([originalError, cleanupError]);
    expect((error as AggregateError).cause).toBe(originalError);
    expect(state.sessions.delete).toHaveBeenCalledTimes(6);
    expect(state.sessions.delete).not.toHaveBeenCalledWith('existing-host');
  });
});
