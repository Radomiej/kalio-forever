import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ConflictException } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppSettingsService } from '../../database/app-settings.service';
import { DrizzleService } from '../../database/drizzle.service';
import { messages, personaKV, personas, sessions, skills } from '../../database/schema';
import { SkillsService } from '../skills/skills.service';
import { PersonaService } from './persona.service';

type Seeds = Record<string, { name: string; systemPrompt: string; model?: string; executionProfileId?: string; allowedTools: string[]; skillIds?: string[] }>;

describe('PersonaService on a real database', () => {
  let folder: string;
  let drizzle: DrizzleService;
  let settings: AppSettingsService;
  let service: PersonaService;

  beforeEach(async () => {
    folder = mkdtempSync(join(tmpdir(), 'kalio-persona-'));
    const values: Record<string, string> = { DATABASE_PATH: join(folder, 'kalio.db') };
    drizzle = new DrizzleService({ get: (key: string, fallback?: string) => values[key] ?? fallback } as never);
    await drizzle.onModuleInit();
    settings = new AppSettingsService(drizzle);
    service = new PersonaService(drizzle, settings);
  });
  afterEach(() => {
    vi.useRealTimers();
    drizzle.onModuleDestroy();
    rmSync(folder, { recursive: true, force: true });
  });

  const row = (id: string) => drizzle.db.select().from(personas).where(eq(personas.id, id)).get()!;

  describe('delete', () => {
    const addChat = (id: string, personaId: string) => {
      const at = new Date(1000);
      drizzle.db.insert(sessions).values({ id, personaId, title: id, createdAt: at, updatedAt: at }).run();
      drizzle.db.insert(messages).values({ id: `${id}-m`, sessionId: id, role: 'user', content: 'keep me', createdAt: at }).run();
    };

    it('keeps the chats and their messages and moves them to the default persona', async () => {
      await service.onApplicationBootstrap();
      const persona = await service.create({ name: 'Mine', model: '', systemPrompt: 'x', allowedTools: [] } as never);
      await service.setKV(persona.id, 'note', 'private');
      addChat('chat-mine', persona.id);
      addChat('chat-other', 'dev');

      await service.remove(persona.id);

      expect(drizzle.db.select().from(sessions).all().map(({ id, personaId, updatedAt }) => [id, personaId, updatedAt.getTime()]))
        .toEqual([['chat-mine', 'default', 1000], ['chat-other', 'dev', 1000]]);
      expect(drizzle.db.select().from(messages).all()).toHaveLength(2);
      expect(drizzle.db.select().from(personaKV).all()).toEqual([]);
      await expect(service.findOne(persona.id)).rejects.toThrow('not found');
    });

    it('is the only place that deletes personas, because the foreign key deletes their chats', () => {
      const root = join(__dirname, '../..');
      const sources = (readdirSync(root, { recursive: true }) as string[]).filter((file) => file.endsWith('.ts') && !file.endsWith('.spec.ts'));
      const deleting = sources.filter((file) => /\.delete\((?:schema\.)?personas\)|(?:DELETE FROM|REPLACE INTO)\s+["`]?personas\b/i.test(readFileSync(join(root, file), 'utf8')));
      expect(deleting.map((file) => file.replaceAll('\\', '/'))).toEqual(['modules/persona/persona.service.ts']);
    });

    it('refuses to delete the default persona', async () => {
      await service.onApplicationBootstrap();
      addChat('chat', 'default');
      await expect(service.remove('default')).rejects.toThrow(ConflictException);
      expect(drizzle.db.select().from(messages).all()).toHaveLength(1);
    });

    it('deletes nothing when there is no default persona to move the chats to', async () => {
      const persona = await service.create({ name: 'Mine', model: '', systemPrompt: 'x', allowedTools: [] } as never);
      addChat('chat', persona.id);
      await expect(service.remove(persona.id)).rejects.toThrow(ConflictException);
      expect(drizzle.db.select().from(messages).all()).toHaveLength(1);
      expect(row(persona.id).name).toBe('Mine');
    });

    it('deletes a persona that only an inactive HITL role names', async () => {
      await service.onApplicationBootstrap();
      const persona = await service.create({ name: 'Mine', model: '', systemPrompt: 'x', allowedTools: [] } as never);
      await settings.set('hitl.mode', 'manual');
      await settings.set('hitl.autoPersonaId', persona.id);
      await expect(service.remove(persona.id)).resolves.toBeUndefined();
    });
  });

  describe('built-in personas at start', () => {
    const seeds = (version: string): Seeds => Object.fromEntries(['default', 'dev', 'writer'].map((id) =>
      [id, { name: `${id} ${version}`, systemPrompt: `prompt ${version}`, allowedTools: [`tool-${version}`], skillIds: [] }]));
    const start = (version: string) => {
      const next = new PersonaService(drizzle, settings);
      vi.spyOn(next as unknown as { loadPersonasConfig(): Seeds }, 'loadPersonasConfig').mockReturnValue(seeds(version));
      return next.onApplicationBootstrap();
    };
    /** What a version without the ledger leaves behind. */
    const asOlderVersion = async (stamp: Date) => {
      await settings.delete('seed.personas');
      drizzle.db.update(personas).set({ updatedAt: stamp }).run();
    };

    it('keeps edits over restarts and updates, and refreshes the rest', async () => {
      await start('v1');
      const stamp = row('dev').updatedAt;
      await service.update('dev', { name: 'My dev', allowedTools: [] } as never);
      const edited = row('dev').updatedAt;

      await start('v1');
      expect(row('dev')).toMatchObject({ name: 'My dev', allowedTools: [], systemPrompt: 'prompt v1', updatedAt: edited });

      await start('v2');
      expect(row('dev')).toMatchObject({ name: 'My dev', allowedTools: [], systemPrompt: 'prompt v2', updatedAt: edited });
      expect(row('writer')).toMatchObject({ name: 'writer v2', allowedTools: ['tool-v2'], systemPrompt: 'prompt v2', updatedAt: stamp });
    });

    it('follows updates again once the user restores the built-in value', async () => {
      await start('v1');
      await service.update('dev', { name: 'My dev' } as never);
      await start('v2');
      await service.update('dev', { name: 'dev v2' } as never);
      await start('v2');
      await start('v3');
      expect(row('dev').name).toBe('dev v3');
    });

    it('at the first start after the update keeps recent edits and does what older versions did for the others', async () => {
      await start('v1');
      await asOlderVersion(new Date(5000));
      drizzle.db.update(personas).set({ allowedTools: ['mine'], systemPrompt: 'my prompt', updatedAt: new Date(9000) }).where(eq(personas.id, 'dev')).run();
      drizzle.db.update(personas).set({ systemPrompt: 'edited long ago' }).where(eq(personas.id, 'writer')).run();

      await start('v2');
      expect(row('dev')).toMatchObject({ name: 'dev v1', allowedTools: ['mine'], systemPrompt: 'my prompt' });
      expect(row('writer')).toMatchObject({ name: 'writer v2', allowedTools: ['tool-v2'], systemPrompt: 'edited long ago' });

      await start('v3');
      expect(row('dev')).toMatchObject({ name: 'dev v1', allowedTools: ['mine'], systemPrompt: 'my prompt' });
      expect(row('writer')).toMatchObject({ name: 'writer v3', systemPrompt: 'edited long ago' });
    });

    it('repairs itself when a start stopped between writing the personas and the ledger', async () => {
      await start('v1');
      const before = await settings.get('seed.personas');
      await start('v2');
      await settings.set('seed.personas', before!);
      await start('v2');
      await start('v3');
      expect(row('dev').name).toBe('dev v3');
    });

    it('keeps everything that differs when the ledger is unreadable', async () => {
      await start('v1');
      await settings.set('seed.personas', '{broken');
      await start('v2');
      expect(row('dev').name).toBe('dev v1');
    });
  });

  it('keeps an edited built-in skill and restores a missing one', async () => {
    const id = 'architecture-agent-superpowers';
    const start = () => new SkillsService(drizzle, settings).onApplicationBootstrap();
    await start();
    const original = drizzle.db.select().from(skills).get()!;
    drizzle.db.update(skills).set({ prompt: 'my prompt' }).where(eq(skills.id, id)).run();
    await start();
    expect(drizzle.db.select().from(skills).get()).toMatchObject({ prompt: 'my prompt', name: original.name });
    await settings.delete('seed.skills');
    await start();
    expect(drizzle.db.select().from(skills).get()?.prompt).toBe('my prompt');
    drizzle.db.delete(skills).run();
    await start();
    expect(drizzle.db.select().from(skills).get()?.prompt).toBe(original.prompt);
  });
});
