import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

// design.md § Design tokens: font sizes come from the type scale only.
const SRC = join(__dirname, '..');
const ARBITRARY_FONT_SIZE = /\btext-\[\d+(?:\.\d+)?(?:px|rem|em)\]/g;
// Status colours use the semantic tokens, which have dark, light and high-contrast values.
const LIGHT_STATUS_SHADE = /(?<![\w-])[a-z-]+-(?:sky|emerald|amber|rose)-(?:100|200|300|400)(?![\w-])/g;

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
});
