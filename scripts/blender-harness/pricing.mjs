// USD per 1M tokens [input, output, cached input]. Anthropic: list prices (cache read rates from the model table).
// OpenAI: unverified (secondary sources, Terra $1/$5, Sol $2/$10; nothing found for Luna or gpt-5.4-mini), so
// cautious estimates are used; cached input is assumed at 10% of input. Anthropic cache writes are billed as input.
export const PRICES = {
  'claude-haiku-4-5': [1, 5, 0.1],
  'claude-sonnet-5-5': [2, 10, 0.1],
  'claude-opus-5-5': [4, 20, 0.2],
  'gpt-5.4-mini': [2, 10, 0.2],
  'gpt-6.1-terra': [1, 5, 0.1],
  'gpt-6-luna': [1, 5, 0.1],
  'gpt-6.2-sol': [2, 10, 0.2],
  'claude-fable-5-2': [8, 40, 0.2],
  'gpt-6.3-astra': [8, 40, 0.8],
};

/** cachedPromptTokens is the cache-hit share already included in promptTokens. */
export function priceOf(model, usage) {
  const [inPrice, outPrice, cachedPrice] = PRICES[model] ?? [5, 25, 5];
  const cached = Math.min(usage.cachedPromptTokens ?? 0, usage.promptTokens);
  return ((usage.promptTokens - cached) * inPrice + cached * cachedPrice + usage.completionTokens * outPrice) / 1e6;
}

/** Sums llm_response audit rows; rows without provider usage fall back to the runtime's token estimates. */
export function sumUsage(rows) {
  return rows.reduce((acc, row) => {
    const u = row.data?.usage ?? {};
    return {
      promptTokens: acc.promptTokens + (u.promptTokens ?? row.data?.estimatedInputTokens ?? 0),
      completionTokens: acc.completionTokens + (u.completionTokens ?? row.data?.estimatedOutputTokens ?? 0),
      cachedPromptTokens: acc.cachedPromptTokens + (u.cachedPromptTokens ?? 0),
    };
  }, { promptTokens: 0, completionTokens: 0, cachedPromptTokens: 0 });
}
