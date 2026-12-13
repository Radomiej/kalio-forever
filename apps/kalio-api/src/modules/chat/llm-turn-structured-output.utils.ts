import type { LLMStructuredOutputRequest } from '@kalio/types';
import type { ContextManagedLLMMessage } from '../../common/utils/context-managed-llm-message.util';

export function structuredOutputRepairMessage(
  structuredOutput: LLMStructuredOutputRequest,
  error: unknown,
): ContextManagedLLMMessage {
  return {
    role: 'user',
    content: [
      'Return only valid JSON for the requested structured output schema.',
      'Do not include prose, markdown fences, explanations, or a wrapper object.',
      `Schema name: ${structuredOutput.name}`,
      `Schema: ${JSON.stringify(structuredOutput.schema)}`,
      `Rejected previous output: ${errorMessage(error)}`,
    ].join('\n'),
  };
}

export function isStructuredOutputError(error: unknown): boolean {
  return typeof error === 'object'
    && error !== null
    && 'code' in error
    && (error as { code?: unknown }).code === 'LLM_BAD_STRUCTURED_OUTPUT';
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
