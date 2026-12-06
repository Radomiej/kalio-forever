import { afterEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import type { CreateArchitectureRunDto, ExecutionProfileLookupPort } from '@kalio/types';
import * as schema from '../../database/schema';
import { profileAdmissionFixture } from '../chat/session-profile-admission.fixture';
import { resolveExecutionProfileId } from '../agent-runtime/execution-profile.utils';
import { ArchitectureRegistryService } from './architecture-registry.service';
import { ArchitectureRunPreparationService } from './architecture-run-preparation.service';

const fixtures: ReturnType<typeof profileAdmissionFixture>[] = [];
afterEach(() => fixtures.splice(0).forEach(f => f.client.close()));

function fixture() {
  const f = profileAdmissionFixture(); fixtures.push(f);
  const now = new Date();
  f.database.db.insert(schema.personas).values({
    id: 'default', name: 'Default', model: 'old', createdAt: now, updatedAt: now,
  }).onConflictDoNothing().run();
  const registry = new ArchitectureRegistryService();
  const architecture = registry.findOne('strategic-decision-council')!;
  const attach = vi.fn(async () => undefined);
  const lookup: ExecutionProfileLookupPort = {
    assertEnabled: id => f.profiles.assertEnabled(id), getDefaultId: async () => 'old', resolveId: resolveExecutionProfileId,
  };
  Object.assign(f.sessions, { executionProfiles: lookup });
  const service = new ArchitectureRunPreparationService(registry, f.sessions,
    undefined, undefined, { attach }, lookup);
  const dto: CreateArchitectureRunDto = {
    schemaId: architecture.id, prompt: 'Offline admission regression',
    context: { parentSessionId: 's' },
    slotOverrides: Object.fromEntries(architecture.roleSlots.map(slot => [slot.id, 'old'])),
  };
  return { ...f, attach, service, dto, architecture };
}

describe('architecture preparation cleanup with real SQLite session admission', () => {
  it.each(['missing persona', 'disabled profile', 'Goal profile mismatch'] as const)(
    'leaves only the pre-existing host after a later %s failure', async failure => {
      const f = fixture();
      const laterSlot = f.architecture.roleSlots[1]!;
      f.dto.slotOverrides![laterSlot.id] = failure === 'missing persona' ? 'missing-persona' : 'new';
      if (failure === 'disabled profile') {
        f.database.db.update(schema.executionProfiles).set({ enabled: false }).where(eq(schema.executionProfiles.id, 'new')).run();
      }
      if (failure === 'Goal profile mismatch') f.dto.context!['goalProtocol'] = 1;
      const create = vi.spyOn(f.sessions, 'createWithId');
      await expect(f.service.prepareRun(f.dto, 'running')).rejects.toThrow();
      const succeeded = await Promise.allSettled(create.mock.results.map(result => result.value as Promise<unknown>));
      expect(succeeded.filter(result => result.status === 'fulfilled').length).toBeGreaterThan(1);
      expect((await f.sessions.list()).map(session => session.id)).toEqual(['s']);
      expect(f.attach).not.toHaveBeenCalled();
    },
  );

  it('removes all persisted branches when durable Goal admission fails', async () => {
    const f = fixture();
    f.dto.context!['goalProtocol'] = 1;
    f.attach.mockRejectedValue(new Error('GOAL_ADMISSION_FAILED'));
    await expect(f.service.prepareRun(f.dto, 'running')).rejects.toThrow('GOAL_ADMISSION_FAILED');
    expect(f.attach).toHaveBeenCalledOnce();
    expect((await f.sessions.list()).map(session => session.id)).toEqual(['s']);
  });
});
