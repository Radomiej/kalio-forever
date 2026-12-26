import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

// design.md § Design tokens: font sizes come from the type scale only.
const SRC = join(__dirname, '..');
const ARBITRARY_FONT_SIZE = /\btext-\[\d+(?:\.\d+)?(?:px|rem|em)\]/g;
// Status colours use the semantic tokens, which have dark, light and high-contrast values.
const LIGHT_STATUS_SHADE = /(?<![\w-])[a-z-]+-(?:sky|emerald|amber|rose)-(?:100|200|300|400)(?![\w-])/g;
// Secondary text is `text-muted`: each theme sets its strength so it stays readable.
const FAINT_TEXT = /(?<![\w-])(?:text-base-content\/(?:25|30|35|40|45|50|55|60|65)|text-(?:info|success|warning|error)\/\d+)(?!\d)/g;
// `*-content` colours are made for a solid fill; on a pale tint they are invisible.
const CONTENT_ON_TINT = /bg-(info|success|warning|error)\/\d+[^"'`]*text-\1-content/g;

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return /\.(tsx|ts)$/.test(name) && !/\.(test|spec|stories)\.tsx?$/.test(name) ? [path] : [];
  });
}

describe('design tokens guard', () => {
  it('uses no arbitrary font sizes such as text-[10px]', () => {
    const offenders = sourceFiles(SRC).flatMap((file) => {
      const hits = readFileSync(file, 'utf8').match(ARBITRARY_FONT_SIZE) ?? [];
      return hits.map((hit) => `${relative(SRC, file)}: ${hit}`);
    });
    expect(offenders).toEqual([]);
  });

  it('uses info/success/warning/error instead of light sky/emerald/amber/rose shades', () => {
    const offenders = sourceFiles(SRC).flatMap((file) => {
      const hits = readFileSync(file, 'utf8').match(LIGHT_STATUS_SHADE) ?? [];
      return hits.map((hit) => `${relative(SRC, file)}: ${hit}`);
    });
    expect(offenders).toEqual([]);
  });

  it('uses text-muted instead of faint text opacities', () => {
    const offenders = sourceFiles(SRC).flatMap((file) => {
      const hits = readFileSync(file, 'utf8').match(FAINT_TEXT) ?? [];
      return hits.map((hit) => `${relative(SRC, file)}: ${hit}`);
    });
    expect(offenders).toEqual([]);
  });

  it('does not put *-content text on a pale status tint', () => {
    const offenders = sourceFiles(SRC).flatMap((file) => {
      const hits = readFileSync(file, 'utf8').match(CONTENT_ON_TINT) ?? [];
      return hits.map((hit) => `${relative(SRC, file)}: ${hit}`);
    });
    expect(offenders).toEqual([]);
  });
});
