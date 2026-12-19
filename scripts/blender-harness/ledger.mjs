// Shared spend ledger (outputs/blender-harness/spend.json) for run-harness and judge-eval.
// Always re-read before writing: a driver that wrote back its startup copy lost entries written by
// another process in between (2026-12-18: a $1.76 judge-eval entry vanished and the cap guard under-counted).
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

export function readLedger(path) {
  return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : { totalUsd: 0, runs: [] };
}

/** Appends one entry to the current file contents and returns the new total. */
export function appendLedger(path, entry) {
  const ledger = readLedger(path);
  ledger.totalUsd += entry.usd;
  ledger.runs.push(entry);
  writeFileSync(path, JSON.stringify(ledger, null, 2));
  return ledger.totalUsd;
}
