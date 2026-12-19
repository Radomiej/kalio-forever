import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pickSections, sand3dModelerPrompt, API_SECTIONS, GUIDELINE_SECTIONS } from './sand3d-prompt.mjs';

const doc = '# sand3d\nrules\n## Solids\nbox(name, w, d, h)\n## Implicit fields\nfield(...)\n## Edits\ncut(a, b)\n';

test('keeps only the listed sections, in document order', () => {
  const out = pickSections(doc, ['# sand3d', '## Edits', '## Solids']);
  assert.match(out, /rules/);
  assert.match(out, /box\(name/);
  assert.match(out, /cut\(a, b\)/);
  assert.doesNotMatch(out, /Implicit|field\(/);
  assert.ok(out.indexOf('## Solids') < out.indexOf('## Edits'));
});

test('throws when a listed section is missing, so a sand3d docs change is noticed', () => {
  assert.throws(() => pickSections(doc, ['## Solids', '## Joints']), /missing section "## Joints"/);
});

test('the modeler prompt keeps the core verbs and drops the unused sections', () => {
  const dir = mkdtempSync(join(tmpdir(), 's3d-'));
  const api = [...API_SECTIONS, '## Implicit fields', '## Colour functions'].map((h) => `${h}\nbody of ${h}\n`).join('');
  const guide = [...GUIDELINE_SECTIONS, '## 8. One frame per joint', '## Natural forms'].map((h) => `${h}\nbody of ${h}\n`).join('');
  writeFileSync(join(dir, 'api.md'), api);
  writeFileSync(join(dir, 'guidelines.md'), guide);
  const prompt = sand3dModelerPrompt(dir);
  for (const h of [...API_SECTIONS, ...GUIDELINE_SECTIONS]) assert.ok(prompt.includes(`body of ${h}`), h);
  for (const h of ['## Implicit fields', '## Colour functions', '## 8. One frame per joint', '## Natural forms']) {
    assert.ok(!prompt.includes(`body of ${h}`), h);
  }
});
