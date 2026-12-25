import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

// design.md § Design tokens: font sizes come from the type scale only.
const SRC = join(__dirname, '..');
const ARBITRARY_FONT_SIZE = /\btext-\[\d+(?:\.\d+)?(?:px|rem|em)\]/g;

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
});
