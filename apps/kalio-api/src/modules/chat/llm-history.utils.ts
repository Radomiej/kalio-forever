import type { ToolMeta } from '@kalio/types';
import type { ContextManagedLLMMessage } from '../../common/utils/context-managed-llm-message.util';
import { getReasoningContent } from '../../common/utils/context-managed-llm-message.util';
import { isToolImageServeReference } from '../../common/utils/tool-image-content';

const CHARS_PER_TOKEN = 4;
const IMAGE_PART_TOKENS = 85;
const SAFE_CONTEXT_RATIO = 0.8;
/**
 * Old tool exchanges are dropped in steps of this share of the window, not just enough to fit (T-75).
 * History is rebuilt on every request; a just-enough cut moved the start of the prompt each time, so the
 * provider prompt cache matched only the system prompt. With steps the kept prefix stays identical until
 * the history has grown by a whole step. Cost: up to one step of extra old context is dropped.
 */
const COMPACTION_STEP_RATIO = 0.25;
const MAX_INLINE_STRING_CHARS = 1500;
const MAX_TOOL_RESULT_PREVIEW_CHARS = 4000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function estimateTextTokens(text: string): number {
  if (!text) return 0;
  return Math.ceil(text.length / CHARS_PER_TOKEN);
}

function truncateText(text: string, maxChars = MAX_INLINE_STRING_CHARS): string {
  if (text.length <= maxChars) {
    return text;
  }

  const omittedChars = text.length - maxChars;
  return `${text.slice(0, maxChars)}...[truncated ${omittedChars} chars for context safety]`;
}

function buildInlineDataMarker(root: Record<string, unknown> | null): string {
  const segments = ['inline binary omitted'];
  if (typeof root?.['path'] === 'string' && root['path'].trim().length > 0) {
    segments.push(`path=${root['path']}`);
  }
  if (typeof root?.['download_url'] === 'string' && root['download_url'].trim().length > 0) {
    segments.push(`download_url=${root['download_url']}`);
  }
  return `[${segments.join('; ')}]`;
}

const BASE64_LIKE = /^[A-Za-z0-9+/=_\-\r\n]+$/;

/** A wide cap never applies to binary-looking text: it keeps the strict cap (T-13). */
function capText(text: string, stringCap: number): string {
  return truncateText(text, text.length >= 1000 && BASE64_LIKE.test(text) ? MAX_INLINE_STRING_CHARS : stringCap);
}

function sanitizeJsonValue(value: unknown, root: Record<string, unknown> | null, stringCap = MAX_INLINE_STRING_CHARS): unknown {
  if (typeof value === 'string') {
    if (value.startsWith('data:')) {
      return buildInlineDataMarker(root);
    }
    return capText(value, stringCap);
  }

  if (Array.isArray(value)) {
    return value.map((item) => sanitizeJsonValue(item, root, stringCap));
  }

  if (!isRecord(value)) {
    return value;
  }

  const currentRoot = root ?? value;
  const sanitized: Record<string, unknown> = {};
  for (const [key, nestedValue] of Object.entries(value)) {
    // Stored native image results reference VFS; the model keeps seeing the same marker as for inline bytes.
    sanitized[key] = key === 'image_url' && typeof nestedValue === 'string' && isToolImageServeReference(nestedValue)
      ? buildInlineDataMarker(currentRoot)
      : sanitizeJsonValue(nestedValue, currentRoot, stringCap);
  }
  return sanitized;
}

function isAgentFlowToolResultPayload(value: unknown): value is Record<string, unknown> {
  return isRecord(value)
    && typeof value['flowRunId'] === 'string'
    && typeof value['childSessionId'] === 'string';
}

function copySanitizedField(
  target: Record<string, unknown>,
  source: Record<string, unknown>,
  key: string,
  stringCap: number,
): void {
  if (!(key in source)) {
    return;
  }
  target[key] = sanitizeJsonValue(source[key], source, stringCap);
}

function summarizeAgentFlowToolResultPayload(payload: Record<string, unknown>, stringCap: number): Record<string, unknown> {
  const summarized: Record<string, unknown> = {};
  for (const key of [
    'flowRunId',
    'flowDefinitionId',
    'parentSessionId',
    'parentToolCallId',
    'childSessionId',
    'status',
    'summary',
    'decisions',
    'nextActions',
    'artifacts',
    'returnToOrchestratorCount',
    'openChatSessionId',
    'openGraphRunId',
  ]) {
    copySanitizedField(summarized, payload, key, stringCap);
  }

  if (Array.isArray(payload['tracePreview'])) {
    summarized['tracePreview'] = [{
      omitted: payload['tracePreview'].length,
      reason: 'omitted for context safety',
    }];
  }
  return summarized;
}

export function estimateContentTokens(content: ContextManagedLLMMessage['content']): number {
  if (typeof content === 'string') {
    return estimateTextTokens(content);
  }

  let total = 0;
  for (const part of content) {
    if (part.type === 'text') {
      total += estimateTextTokens(part.text);
      continue;
    }

    if (part.type === 'image_url') {
      total += IMAGE_PART_TOKENS;
    }
  }
  return total;
}

export function estimateMessageTokens(message: ContextManagedLLMMessage): number {
  let total = estimateContentTokens(message.content);

  total += estimateTextTokens(getReasoningContent(message));

  if ('toolCalls' in message && Array.isArray(message.toolCalls) && message.toolCalls.length > 0) {
    total += estimateTextTokens(JSON.stringify(message.toolCalls));
  }

  if ('toolCallId' in message && typeof message.toolCallId === 'string') {
    total += estimateTextTokens(message.toolCallId);
  }

  return total;
}

export function estimateToolTokens(toolMetas: ToolMeta[]): number {
  if (toolMetas.length === 0) {
    return 0;
  }

  const serialized = toolMetas.map((toolMeta) => JSON.stringify(toolMeta)).join('\n');
  return estimateTextTokens(serialized);
}

function isWebSearchChunkRecord(value: unknown): value is {
  content: string;
  citationUrls?: unknown;
  blockType?: unknown;
  headingPath?: unknown;
} {
  return isRecord(value) && typeof value['content'] === 'string';
}

function isWebSearchPayload(value: unknown): value is {
  answer?: unknown;
  citations?: unknown;
  provider?: unknown;
  model?: unknown;
  offline?: unknown;
  results: unknown[];
} {
  return isRecord(value) && Array.isArray(value['results']);
}

function sanitizeWebSearchPayload(payload: {
  answer?: unknown;
  citations?: unknown;
  provider?: unknown;
  model?: unknown;
  offline?: unknown;
  results: unknown[];
}): string {
  const results = payload.results
    .filter(isWebSearchChunkRecord)
    .slice(0, 3)
    .map((chunk) => ({
      content: truncateText(chunk.content, 760),
      citationUrls: Array.isArray(chunk.citationUrls)
        ? chunk.citationUrls.filter((url): url is string => typeof url === 'string').slice(0, 5)
        : [],
      blockType: typeof chunk.blockType === 'string' ? chunk.blockType : 'paragraph',
      headingPath: Array.isArray(chunk.headingPath)
        ? chunk.headingPath.filter((part): part is string => typeof part === 'string').slice(0, 6)
        : [],
    }));

  return JSON.stringify({
    answer: typeof payload.answer === 'string' ? truncateText(payload.answer, 600) : '',
    citations: Array.isArray(payload.citations)
      ? payload.citations.filter((url): url is string => typeof url === 'string').slice(0, 8)
      : [],
    provider: typeof payload.provider === 'string' ? payload.provider : '',
    model: typeof payload.model === 'string' ? payload.model : '',
    offline: payload.offline === true,
    results,
  });
}

export class ActiveTurnContextBudgetError extends Error {
  constructor() {
    super('Active turn exceeds safe context budget; committed tool evidence cannot be discarded.');
  }
}

export function getSafeContextTarget(contextWindowSize: number): number {
  return Math.max(256, Math.floor(contextWindowSize * SAFE_CONTEXT_RATIO));
}

function totalHistoryTokens(messages: ContextManagedLLMMessage[], toolMetas: ToolMeta[], devinAcp: boolean): number {
  let total = estimateToolTokens(toolMetas);
  for (const message of messages) {
    // ACP renders assistant text as plain text, without reasoning or function declarations.
    total += devinAcp && message.role === 'assistant'
      ? estimateContentTokens(message.content) : estimateMessageTokens(message);
  }
  return total;
}

function removeIndexes(messages: ContextManagedLLMMessage[], indexes: Set<number>): ContextManagedLLMMessage[] {
  return messages.filter((_, index) => !indexes.has(index));
}

function findOldestToolPair(messages: ContextManagedLLMMessage[]): number[] | null {
  for (let toolIndex = 0; toolIndex < messages.length; toolIndex += 1) {
    const toolMessage = messages[toolIndex];
    if (toolMessage.role !== 'tool' || !('toolCallId' in toolMessage) || typeof toolMessage.toolCallId !== 'string') {
      continue;
    }

    const assistantIndex = messages.findIndex(
      (candidate) =>
        candidate.role === 'assistant' &&
        'toolCalls' in candidate &&
        Array.isArray(candidate.toolCalls) &&
        candidate.toolCalls.some((toolCall) => toolCall.id === toolMessage.toolCallId),
    );

    if (assistantIndex >= 0) {
      const callIds = new Set(messages[assistantIndex].toolCalls?.map((call) => call.id));
      return [assistantIndex, ...messages.flatMap((message, index) =>
        message.role === 'tool' && typeof message.toolCallId === 'string'
          && callIds.has(message.toolCallId) ? [index] : [])];
    }
  }

  return null;
}

function findOldestIndex(
  messages: ContextManagedLLMMessage[],
  predicate: (message: ContextManagedLLMMessage, index: number) => boolean,
): number {
  return messages.findIndex(predicate);
}

function truncateMessageContent(message: ContextManagedLLMMessage): ContextManagedLLMMessage {
  const reasoningContent = getReasoningContent(message);
  const truncatedReasoningContent = reasoningContent
    ? truncateText(reasoningContent, MAX_TOOL_RESULT_PREVIEW_CHARS)
    : undefined;

  if (typeof message.content === 'string') {
    return {
      ...message,
      ...(truncatedReasoningContent ? { reasoningContent: truncatedReasoningContent } : {}),
      content: truncateText(message.content, MAX_TOOL_RESULT_PREVIEW_CHARS),
    };
  }

  return {
    ...message,
    ...(truncatedReasoningContent ? { reasoningContent: truncatedReasoningContent } : {}),
    content: message.content.map((part) =>
      part.type === 'text'
        ? { ...part, text: truncateText(part.text, MAX_TOOL_RESULT_PREVIEW_CHARS) }
        : part,
    ),
  };
}

export function prepareHistoryForLLM(
  messages: ContextManagedLLMMessage[],
  systemPrompt: string,
  contextWindowSize: number,
  toolMetas: ToolMeta[],
  devinAcp = false,
): { history: ContextManagedLLMMessage[]; unboundedHistoryCount: number; compacted: boolean } {
  const unboundedHistory = systemPrompt
    ? [{ role: 'system', content: systemPrompt } satisfies ContextManagedLLMMessage, ...messages]
    : [...messages];
  const history = compactLLMHistory(unboundedHistory, contextWindowSize, toolMetas, devinAcp);

  return {
    history,
    unboundedHistoryCount: unboundedHistory.length,
    compacted: JSON.stringify(history) !== JSON.stringify(unboundedHistory),
  };
}

/**
 * Strict mode (default) caps strings at 1500 and the row at 4000 chars. Wide mode (`stringCap`, active turn
 * only, T-13) caps strings at `stringCap` and has no row cap, so the JSON stays valid.
 */
export function sanitizeToolResultContentForLLM(content: string, options?: { stringCap?: number }): string {
  if (!content) {
    return content;
  }
  const wideCap = options?.stringCap;

  let parsed: unknown;
  try {
    parsed = JSON.parse(content) as unknown;
  } catch {
    // Plain-text tool output: cap it as text.
    return wideCap ? capText(content, wideCap) : truncateText(content, MAX_TOOL_RESULT_PREVIEW_CHARS);
  }
  if (isWebSearchPayload(parsed)) {
    return sanitizeWebSearchPayload(parsed);
  }
  const stringCap = wideCap ?? MAX_INLINE_STRING_CHARS;
  if (isAgentFlowToolResultPayload(parsed)) {
    return JSON.stringify(summarizeAgentFlowToolResultPayload(parsed, stringCap));
  }
  const serialized = JSON.stringify(sanitizeJsonValue(parsed, isRecord(parsed) ? parsed : null, stringCap));

  if (wideCap || serialized.length <= MAX_TOOL_RESULT_PREVIEW_CHARS) {
    return serialized;
  }

  return `[tool result truncated for context safety]\n${serialized.slice(0, MAX_TOOL_RESULT_PREVIEW_CHARS)}`;
}

function compactEarlierDevinReads(messages: ContextManagedLLMMessage[]): ContextManagedLLMMessage[] {
  const readIds = new Set(messages.flatMap(message => message.toolCalls ?? [])
    .filter(call => call.name === 'fs_read').map(call => call.id));
  const recentResults = new Set(messages.filter(message => message.role === 'tool').slice(-5));
  return messages.map(message => {
    if (message.role !== 'tool' || !message.toolCallId || !readIds.has(message.toolCallId)
      || recentResults.has(message) || typeof message.content !== 'string'
      || !message.content.startsWith('{')) return message;
    try {
      const result: unknown = JSON.parse(message.content);
      if (!isRecord(result) || typeof result.path !== 'string' || typeof result.sha256 !== 'string'
        || typeof result.content !== 'string' || result.content.length <= 320
        || Object.keys(result).some(key => !['path', 'sha256', 'lines', 'content'].includes(key))) return message;
      return { ...message, content: JSON.stringify({ ...result, content: truncateText(result.content, 320) }) };
    } catch {
      // Persisted tool text is not always JSON. Leave unrecognized evidence intact.
      return message;
    }
  });
}

export function compactLLMHistory(
  messages: ContextManagedLLMMessage[],
  contextWindowSize: number,
  toolMetas: ToolMeta[],
  devinAcp = false,
  /** Tokens kept free for content added after compaction (tool images, T-42). */
  reserveTokens = 0,
): ContextManagedLLMMessage[] {
  if (messages.length === 0 || contextWindowSize <= 0) {
    return messages;
  }

  const safeTarget = getSafeContextTarget(contextWindowSize) - reserveTokens;
  if (totalHistoryTokens(messages, toolMetas, devinAcp) <= safeTarget) {
    return messages;
  }

  const systemMessage = messages[0]?.role === 'system' ? messages[0] : null;
  let body = systemMessage ? messages.slice(1) : [...messages];
  if (devinAcp) body = compactEarlierDevinReads(body);
  let activeStart = body.map((message) => message.role).lastIndexOf('user');
  activeStart = Math.max(0, activeStart);
  // A result may follow a user approval while its owning call precedes it.
  // Expand to retain every linked exchange, including multi-call messages.
  for (;;) {
    const activeIds = new Set(body.slice(activeStart)
      .filter((message) => message.role === 'tool')
      .map((message) => message.toolCallId));
    const owner = body.findIndex((message) => message.role === 'assistant'
      && message.toolCalls?.some((call) => activeIds.has(call.id)));
    if (owner < 0 || owner >= activeStart) break;
    activeStart = owner;
  }

  const step = Math.max(256, Math.floor(contextWindowSize * COMPACTION_STEP_RATIO));
  const deficit = totalHistoryTokens(systemMessage ? [systemMessage, ...body] : body, toolMetas, devinAcp) - safeTarget;
  const dropGoal = Math.ceil(deficit / step) * step;
  for (let dropped = 0; dropped < dropGoal;) {
    const toolPair = findOldestToolPair(body.slice(0, activeStart));
    if (!toolPair) break;
    dropped += toolPair.reduce((sum, index) => sum + estimateMessageTokens(body[index]), 0);
    body = removeIndexes(body, new Set(toolPair));
    activeStart -= toolPair.length;
  }

  while (body.length > 0 && totalHistoryTokens(systemMessage ? [systemMessage, ...body] : body, toolMetas, devinAcp) > safeTarget) {
    const historical = body.slice(0, activeStart);
    const toolPair = findOldestToolPair(historical);
    if (toolPair) {
      body = removeIndexes(body, new Set(toolPair));
      activeStart -= toolPair.length;
      continue;
    }

    const standaloneToolIndex = findOldestIndex(historical, (message) => message.role === 'tool');
    if (standaloneToolIndex >= 0) {
      body = removeIndexes(body, new Set([standaloneToolIndex]));
      activeStart -= 1;
      continue;
    }

    const assistantIndex = findOldestIndex(
      historical,
      (message) => message.role === 'assistant' && (!('toolCalls' in message) || !Array.isArray(message.toolCalls) || message.toolCalls.length === 0),
    );
    if (assistantIndex >= 0) {
      body = removeIndexes(body, new Set([assistantIndex]));
      activeStart -= 1;
      continue;
    }

    const firstUserIndex = findOldestIndex(historical, (message) => message.role === 'user');
    const laterUserIndex = findOldestIndex(historical, (message, index) => message.role === 'user' && index !== firstUserIndex);
    if (laterUserIndex >= 0) {
      body = removeIndexes(body, new Set([laterUserIndex]));
      activeStart -= 1;
      continue;
    }

    if (firstUserIndex >= 0 && body.length > 1) {
      body = removeIndexes(body, new Set([firstUserIndex]));
      activeStart -= 1;
      continue;
    }

    const truncationIndex = findOldestIndex(body, (message) => message.role === 'assistant'
      && !message.toolCalls?.length && estimateMessageTokens(message) > 0
      && (!devinAcp || typeof message.content !== 'string' || message.content.length > MAX_TOOL_RESULT_PREVIEW_CHARS)
      && JSON.stringify(truncateMessageContent(message)) !== JSON.stringify(message));
    if (truncationIndex >= 0) {
      body = body.map((message, index) => (index === truncationIndex ? truncateMessageContent(message) : message));
      continue;
    }
    throw new ActiveTurnContextBudgetError();
  }

  return systemMessage ? [systemMessage, ...body] : body;
}
