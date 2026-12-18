import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appendLedger, readLedger } from './ledger.mjs';

test('appending keeps entries another process wrote after this one read the ledger', () => {
  const path = join(mkdtempSync(join(tmpdir(), 'ledger-')), 'spend.json');
  writeFileSync(path, JSON.stringify({ totalUsd: 1, runs: [{ runId: 'a', usd: 1 }] }));
  const seenAtStart = readLedger(path);
  appendLedger(path, { runId: 'judge-eval', usd: 2 }); // another process
  const total = appendLedger(path, { runId: 'b', usd: 0.5 });
  assert.equal(seenAtStart.totalUsd, 1);
  assert.equal(total, 3.5);
  const saved = JSON.parse(readFileSync(path, 'utf8'));
  assert.deepEqual(saved.runs.map((r) => r.runId), ['a', 'judge-eval', 'b']);
});

test('starts an empty ledger when the file is missing', () => {
  const path = join(mkdtempSync(join(tmpdir(), 'ledger-')), 'spend.json');
  assert.equal(readLedger(path).totalUsd, 0);
  assert.equal(appendLedger(path, { runId: 'x', usd: 0.25 }), 0.25);
});
