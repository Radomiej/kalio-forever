import type { ChatMessage, ResponseAttribution } from '@kalio/types';

const PROVIDER_LABELS: Record<string, string> = {
  openai: 'OpenAI',
  anthropic: 'Anthropic',
  openrouter: 'OpenRouter',
  cometapi: 'CometAPI',
  xiaomimimo: 'MiMo',
  ollama: 'Ollama',
  deepseek: 'DeepSeek',
  bitnet: 'BitNet',
  custom: 'Custom LLM',
  mock: 'Mock LLM',
};

const RUNTIME_LABELS: Record<ResponseAttribution['runtimeKind'], string | null> = {
  'direct-llm': null,
  'codex-app-server': 'Codex CLI',
  'claude-agent-sdk': 'Claude Code CLI',
  'devin-api': 'Devin Cloud',
  'devin-cli-acp': 'Devin CLI',
  'devin-cli-print': 'Devin CLI (print)',
};

/** "provider · model" for direct LLMs, "<runtime> · model" for CLI/agent runtimes; null when nothing is known. */
export function formatResponseAttribution(attribution: ResponseAttribution): string | null {
  const runtimeLabel = RUNTIME_LABELS[attribution.runtimeKind] ?? null;
  const provider = attribution.provider?.trim();
  const head = runtimeLabel ?? (provider ? PROVIDER_LABELS[provider.toLowerCase()] ?? provider : null);
  const parts = [head, attribution.model?.trim() || null].filter((part): part is string => Boolean(part));
  return parts.length > 0 ? parts.join(' · ') : null;
}

function attributionKey(attribution: ResponseAttribution): string {
  return [attribution.runtimeKind, attribution.provider ?? '', attribution.model ?? ''].join('\u0000');
}

/** Distinct attributions of assistant messages, ordered by their latest occurrence (a turn can span several models). */
export function collectResponseAttributions(messages: readonly ChatMessage[] | undefined): ResponseAttribution[] {
  const unique = new Map<string, ResponseAttribution>();
  for (const message of messages ?? []) {
    if (message.role !== 'assistant' || !message.attribution) continue;
    const key = attributionKey(message.attribution);
    unique.delete(key);
    unique.set(key, message.attribution);
  }
  return [...unique.values()];
}

/** Attribution of the most recent attributed assistant message, or undefined for legacy transcripts. */
export function latestResponseAttribution(messages: readonly ChatMessage[] | undefined): ResponseAttribution | undefined {
  for (let index = (messages?.length ?? 0) - 1; index >= 0; index--) {
    const message = messages![index]!;
    if (message.role === 'assistant' && message.attribution) return message.attribution;
  }
  return undefined;
}
