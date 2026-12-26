import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException, OnApplicationBootstrap } from '@nestjs/common';
import { nanoid } from 'nanoid';
import { readFileSync } from 'fs';
import { join } from 'path';
import type { Persona, PersonaKV, PersonaSessionConfig, CreatePersonaDto, UpdatePersonaDto } from '@kalio/types';
import { DrizzleService } from '../../database/drizzle.service';
import { AppSettingsService } from '../../database/app-settings.service';
import { hitlRolesUsingPersona } from '../../database/hitl-persona-references';
import { personas, personaKV, sessions } from '../../database/schema';
import { eq } from 'drizzle-orm';
import type { PersonaGraphValidationResult } from './persona-graph-config';
import { validatePersonaGraphConfig } from './persona-graph-config';
import { SeedLedger } from '../../common/seed-ledger';
import { isOutdatedSeedPrompt } from './persona-seed-prompts';
import { buildLabPersonaSeeds } from './persona-lab-seeds';
import { resolveCreateAvatar, resolvePersonaAvatar } from './persona-avatar.utils';

const SEED_LEDGER_KEY = 'seed.personas';
const DEFAULT_PERSONA_ID = 'default';

type SeededPersonaFields = {
  name: string; systemPrompt: string; model: string; executionProfileId?: string; allowedTools: string[]; skillIds: string[];
};
type SeededPersonaRow = SeededPersonaFields & { id: string; updatedAt: Date };

/** What versions without the ledger did at every start; the first start with it still does it once. */
function refreshedByOlderVersions(id: string, field: keyof SeededPersonaFields, existing: SeededPersonaFields, seeded: SeededPersonaFields): boolean {
  if (field === 'systemPrompt') return isOutdatedSeedPrompt(id, existing.systemPrompt, seeded.systemPrompt);
  if (field === 'model') return !existing.model?.trim();
  if (field === 'executionProfileId') return !existing.executionProfileId;
  return true;
}

function mostCommon(values: number[]): number | undefined {
  const counts = new Map<number, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0];
}

@Injectable()
export class PersonaService implements OnApplicationBootstrap {
  private readonly logger = new Logger(PersonaService.name);

  constructor(
    private readonly drizzle: DrizzleService,
    private readonly appSettings: AppSettingsService,
  ) {}

  /** Adds missing built-in personas and refreshes fields the user never changed (docs/spec/seeded-items.md). */
  async onApplicationBootstrap() {
    const now = new Date();
    const storedLedger = await this.appSettings.get(SEED_LEDGER_KEY);
    const ledger = SeedLedger.parse(storedLedger);
    const seeds = Object.entries(this.loadPersonasConfig());
    const rows = new Map<string, SeededPersonaRow | undefined>();
    for (const [id] of seeds) {
      rows.set(id, await this.drizzle.db
        .select({
          id: personas.id, name: personas.name, systemPrompt: personas.systemPrompt, model: personas.model,
          executionProfileId: personas.executionProfileId, allowedTools: personas.allowedTools, skillIds: personas.skillIds,
          updatedAt: personas.updatedAt,
        })
        .from(personas)
        .where(eq(personas.id, id))
        .then((r) => r[0]));
    }
    const lastSeededAt = mostCommon([...rows.values()].flatMap((row) => row ? [row.updatedAt?.getTime() ?? 0] : []));

    for (const [id, config] of seeds) {
      const existing = rows.get(id);
      const seeded: SeededPersonaFields = {
        name: config.name,
        systemPrompt: config.systemPrompt,
        model: config.model ?? '',
        ...(config.executionProfileId ? { executionProfileId: config.executionProfileId } : {}),
        allowedTools: config.allowedTools,
        skillIds: config.skillIds ?? [],
      };

      if (!existing) {
        await this.drizzle.db.insert(personas).values({
          id,
          ...seeded,
          maxToolAttempts: null,
          providerToolNames: [],
          createdAt: now,
          updatedAt: now,
        });
        for (const [field, value] of Object.entries(seeded)) ledger.record(id, field, value);
        this.logger.log(`Seeded ${id} persona`);
        continue;
      }

      // Older versions stamped every built-in persona at each start, so another time means the user edited it since.
      const untouched = ledger.isNew && (existing.updatedAt?.getTime() ?? 0) === lastSeededAt;
      const changes: Partial<SeededPersonaFields> = {};
      for (const field of Object.keys(seeded) as (keyof SeededPersonaFields)[]) {
        const decision = ledger.decide(id, field, existing[field], seeded[field]);
        const refresh = decision === 'refresh' || (decision === 'unknown' && untouched && refreshedByOlderVersions(id, field, existing, seeded));
        if (refresh) Object.assign(changes, { [field]: seeded[field] });
        if (refresh || decision === 'same') ledger.record(id, field, seeded[field]);
      }
      // updatedAt stays: it tells when the user last edited the persona.
      if (Object.keys(changes).length > 0) {
        await this.drizzle.db.update(personas).set(changes).where(eq(personas.id, id));
        this.logger.log(`Updated ${id} persona: ${Object.keys(changes).join(', ')}`);
      }
    }
    const nextLedger = ledger.serialize();
    if (nextLedger !== storedLedger) await this.appSettings.set(SEED_LEDGER_KEY, nextLedger);
  }

  private loadPersonasConfig(): Record<string, {
    name: string;
    systemPrompt: string;
    model?: string;
    executionProfileId?: string;
    allowedTools: string[];
    skillIds?: string[];
  }> {
    try {
      const configPath = join(__dirname, '../../assets/personas.json');
      const configContent = readFileSync(configPath, 'utf-8');
      return {
        ...JSON.parse(configContent),
        ...buildLabPersonaSeeds(),
      };
    } catch (error) {
      this.logger.error('Failed to load personas config', error);
      return {};
    }
  }

  async findAll(): Promise<Persona[]> {
    const rows = await this.drizzle.db.select().from(personas);
    return rows.map(this.mapRow);
  }

  async findOne(id: string): Promise<Persona> {
    const row = await this.drizzle.db.select().from(personas).where(eq(personas.id, id)).then((r) => r[0]);
    if (!row) throw new NotFoundException(`Persona ${id} not found`);
    return this.mapRow(row);
  }

  async create(dto: CreatePersonaDto): Promise<Persona> {
    // NOT NULL columns: reject missing values as 400 instead of a SQLite constraint 500.
    if (typeof dto.name !== 'string' || !dto.name.trim()) throw new BadRequestException('Persona name is required.');
    // An empty model is valid: the persona then uses its profile's or the active model (seed personas rely on it).
    if (typeof dto.model !== 'string') throw new BadRequestException('Persona model is required.');
    if (typeof dto.systemPrompt !== 'string') throw new BadRequestException('Persona systemPrompt is required.');
    const now = new Date();
    const id = nanoid();
    const avatar = resolveCreateAvatar(dto);
    const maxToolAttempts = this.normalizeMaxToolAttempts(dto.maxToolAttempts);
    await this.drizzle.db.insert(personas).values({
      id,
      ...dto,
      maxToolAttempts,
      ...avatar,
      createdAt: now,
      updatedAt: now,
    });
    return this.findOne(id);
  }

  async update(id: string, dto: UpdatePersonaDto): Promise<Persona> {
    await this.findOne(id);
    const updateDto = {
      ...dto,
      ...(Object.prototype.hasOwnProperty.call(dto, 'maxToolAttempts')
        ? { maxToolAttempts: this.normalizeMaxToolAttempts(dto.maxToolAttempts ?? null) }
        : {}),
    };
    await this.drizzle.db
      .update(personas)
      .set({ ...updateDto, updatedAt: new Date() })
      .where(eq(personas.id, id));
    return this.findOne(id);
  }

  /** The persona's chats move to the default persona; the foreign key would delete them. */
  async remove(id: string): Promise<void> {
    const persona = await this.findOne(id);
    if (id === DEFAULT_PERSONA_ID) {
      throw new ConflictException(`Persona "${persona.name}" is the default one and cannot be deleted.`);
    }
    const hitlRoles = hitlRolesUsingPersona(await this.appSettings.getAll('hitl.'), id);
    if (hitlRoles.length > 0) {
      throw new ConflictException(
        `Persona "${persona.name}" is used by HITL as ${hitlRoles.join(', ')}. Choose another persona or turn that role off in Settings → HITL first.`,
      );
    }
    this.drizzle.db.transaction((tx) => {
      if (!tx.select({ id: personas.id }).from(personas).where(eq(personas.id, DEFAULT_PERSONA_ID)).get()) {
        throw new ConflictException('The default persona is missing, so the chats have nowhere to go. Restart Kalio and try again.');
      }
      tx.update(sessions).set({ personaId: DEFAULT_PERSONA_ID }).where(eq(sessions.personaId, id)).run();
      tx.delete(personas).where(eq(personas.id, id)).run();
    });
  }

  async validateGraphConfig(personaId: string, graphConfig: unknown): Promise<PersonaGraphValidationResult> {
    await this.findOne(personaId);
    return validatePersonaGraphConfig(graphConfig);
  }

  async getSessionConfig(personaId: string): Promise<PersonaSessionConfig | null> {
    const persona = await this.drizzle.db.select().from(personas).where(eq(personas.id, personaId)).then((r) => r[0]);
    if (!persona) return null;

    const kvRows = await this.drizzle.db.select().from(personaKV).where(eq(personaKV.personaId, personaId));
    const kv: Record<string, string> = {};
    for (const row of kvRows) kv[row.key] = row.value;

    return {
      systemPrompt: persona.systemPrompt,
      model: persona.model,
      executionProfileId: persona.executionProfileId,
      maxToolAttempts: persona.maxToolAttempts ?? null,
      allowedTools: persona.allowedTools ?? [],
      providerToolNames: persona.providerToolNames ?? [],
      skillIds: persona.skillIds ?? [],
      mcpPolicy: persona.mcpPolicy ?? 'allow_all',
      kv,
    };
  }

  async setKV(personaId: string, key: string, value: string): Promise<PersonaKV> {
    await this.findOne(personaId);
    const existing = await this.drizzle.db
      .select()
      .from(personaKV)
      .where(eq(personaKV.personaId, personaId))
      .then((rows) => rows.find((r) => r.key === key));

    const now = new Date();
    const nowMs = now.getTime();
    if (existing) {
      await this.drizzle.db.update(personaKV).set({ value, updatedAt: now }).where(eq(personaKV.id, existing.id));
      return { id: existing.id, personaId, key, value, updatedAt: nowMs };
    }
    const id = nanoid();
    await this.drizzle.db.insert(personaKV).values({ id, personaId, key, value, updatedAt: now });
    return { id, personaId, key, value, updatedAt: nowMs };
  }

  private mapRow(row: {
    id: string;
    name: string;
    systemPrompt: string;
    model: string;
    executionProfileId?: string | null;
    maxToolAttempts?: number | null;
    allowedTools: string[] | null;
    providerToolNames?: string[] | null;
    skillIds?: string[] | null;
    mcpPolicy?: string | null;
    avatarSeed?: string | null;
    avatarVariant?: string | null;
    avatarPaletteKey?: string | null;
    avatarIndex?: number | null;
    createdAt: number | Date;
    updatedAt: number | Date;
  }): Persona {
    const toMs = (v: number | Date) => v instanceof Date ? v.getTime() : v;
    const avatar = resolvePersonaAvatar(row);
    return {
      id: row.id,
      name: row.name,
      systemPrompt: row.systemPrompt,
      model: row.model,
      ...(row.executionProfileId ? { executionProfileId: row.executionProfileId } : {}),
      maxToolAttempts: row.maxToolAttempts ?? null,
      allowedTools: row.allowedTools ?? [],
      providerToolNames: row.providerToolNames ?? [],
      skillIds: row.skillIds ?? [],
      mcpPolicy: (row.mcpPolicy as import('@kalio/types').MCPPolicy | null | undefined) ?? 'allow_all',
      ...avatar,
      createdAt: toMs(row.createdAt),
      updatedAt: toMs(row.updatedAt),
    };
  }

  private normalizeMaxToolAttempts(value: number | null | undefined): number | null {
    if (value == null) {
      return null;
    }
    const rounded = Math.round(value);
    if (!Number.isFinite(rounded)) {
      return null;
    }
    return Math.max(1, Math.min(100, rounded));
  }
}
