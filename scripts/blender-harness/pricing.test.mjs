import { test } from 'node:test';
import assert from 'node:assert/strict';
import { priceOf, sumUsage } from './pricing.mjs';

test('cached prompt tokens are billed at the cached rate, the rest at the input rate', () => {
  // Sol: $2 in, $0.2 cached, $10 out per MTok.
  const usd = priceOf('gpt-6.2-sol', { promptTokens: 1_000_000, cachedPromptTokens: 800_000, completionTokens: 100_000 });
  assert.equal(usd.toFixed(4), (0.2 * 2 + 0.8 * 0.2 + 0.1 * 10).toFixed(4));
});

test('usage without a cached count is billed entirely at the input rate', () => {
  assert.equal(priceOf('claude-opus-5-5', { promptTokens: 1_000_000, completionTokens: 0 }), 4);
});

test('sumUsage adds cached counts from audit rows and falls back to estimates', () => {
  const rows = [
    { data: { usage: { promptTokens: 100, completionTokens: 10, cachedPromptTokens: 60 } } },
    { data: { usage: { promptTokens: 50, completionTokens: 5 } } },
    { data: { estimatedInputTokens: 7, estimatedOutputTokens: 3 } },
  ];
  assert.deepEqual(sumUsage(rows), { promptTokens: 157, completionTokens: 18, cachedPromptTokens: 60 });
});
