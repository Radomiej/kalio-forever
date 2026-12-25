import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

type Rgb = [number, number, number];

const css = readFileSync(join(__dirname, 'tokens.css'), 'utf8');
const light = /\n\[data-theme="light"\] \{([^}]*)\}/.exec(css)?.[1] ?? '';

function token(name: string): Rgb {
  const match = new RegExp(`--color-${name}: oklch\\(([\\d.]+) ([\\d.]+) ([\\d.]+)\\)`).exec(light);
  if (!match) throw new Error(`light theme token missing: ${name}`);
  const [L, C, h] = match.slice(1).map(Number);
  const a = C * Math.cos((h * Math.PI) / 180);
  const b = C * Math.sin((h * Math.PI) / 180);
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const linear = [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
  return linear.map((value) => {
    const v = Math.min(1, Math.max(0, value));
    return v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055;
  }) as Rgb;
}

function luminance(rgb: Rgb): number {
  const [r, g, b] = rgb.map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(one: Rgb, two: Rgb): number {
  const [high, low] = [luminance(one), luminance(two)].sort((x, y) => y - x);
  return (high + 0.05) / (low + 0.05);
}

describe('light theme contrast (WCAG AA, 4.5:1)', () => {
  it.each(['info', 'success', 'warning', 'error'])('%s is readable as text on its tint and as a fill', (name) => {
    const colour = token(name);
    const surface = token('base-200');
    const tinted = colour.map((v, i) => v * 0.1 + surface[i] * 0.9) as Rgb;
    expect(contrast(colour, tinted)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(colour, token(`${name}-content`))).toBeGreaterThanOrEqual(4.5);
  });
});
