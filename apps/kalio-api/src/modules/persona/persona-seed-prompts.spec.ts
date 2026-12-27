import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { isOutdatedSeedPrompt } from './persona-seed-prompts';

const GARBLED_DASH = '\u00e2\u20ac\u201d';
const GARBLED_ARROW = '\u00e2\u2020\u2019';

describe('built-in persona texts', () => {
  it('contain no characters garbled by a wrong encoding', () => {
    const texts = readFileSync(join(__dirname, '../../assets/personas.json'), 'utf-8');
    expect(texts.match(/[\u00c2\u00c3\u00e2\u0139\u013d][\u0080-\u2122]+/g)).toBeNull();
  });

  it('replace a stored prompt that differs only by garbled characters', () => {
    const next = 'Use tools \u2014 plan \u2192 act.';
    const stored = `Use tools ${GARBLED_DASH} plan ${GARBLED_ARROW} act.`;
    expect(isOutdatedSeedPrompt('default', stored, next)).toBe(true);
    expect(isOutdatedSeedPrompt('default', `${stored} My own rule.`, next)).toBe(false);
  });
});
