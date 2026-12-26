import { createHash } from 'node:crypto';

export type SeedDecision = 'same' | 'refresh' | 'edited' | 'unknown';

/**
 * Remembers which value Kalio itself last wrote into each field of a built-in item, so that an update refreshes only
 * fields the user never touched (docs/spec/seeded-items.md). Stored as JSON in `app_settings`.
 */
export class SeedLedger {
  private constructor(
    private readonly hashes: Record<string, Record<string, string>>,
    /** No ledger yet: the first start after the update that introduced it. */
    readonly isNew: boolean,
  ) {}

  static parse(stored: string | null): SeedLedger {
    if (stored === null) return new SeedLedger({}, true);
    try {
      const parsed: unknown = JSON.parse(stored);
      if (typeof parsed === 'object' && parsed !== null) return new SeedLedger(parsed as Record<string, Record<string, string>>, false);
      throw new Error('The seed ledger is not an object');
    } catch {
      return new SeedLedger({}, false); // Unreadable: nothing is known, so every differing field is kept.
    }
  }

  /** `unknown`: the value differs from the seed and Kalio does not know who wrote it. */
  decide(id: string, field: string, current: unknown, seeded: unknown): SeedDecision {
    if (hash(current) === hash(seeded)) return 'same';
    const recorded = this.hashes[id]?.[field];
    if (recorded === undefined) return 'unknown';
    return recorded === hash(current) ? 'refresh' : 'edited';
  }

  record(id: string, field: string, seeded: unknown): void {
    (this.hashes[id] ??= {})[field] = hash(seeded);
  }

  serialize(): string {
    return JSON.stringify(this.hashes);
  }
}

function hash(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value ?? null)).digest('hex').slice(0, 16);
}
