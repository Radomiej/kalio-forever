import type { LLMToolCall } from '@kalio/types';
import type { ContextManagedLLMMessage } from '../../../common/utils/context-managed-llm-message.util';
import type { LLMToolDef, StreamChatOptions } from '../llm.types';
import { BaseOpenAICompatibleProvider } from './base-openai-compatible.provider';
import { usesOpenAIResponsesApi } from './openai-responses.mapping';
import { streamOpenAIResponses } from './openai-responses.transport';

export class OpenAIProvider extends BaseOpenAICompatibleProvider {
  constructor(apiKey: string, model = 'gpt-4o-mini', baseUrl?: string) {
    super('OpenAI', apiKey, model, baseUrl);
  }

  // api.openai.com rejects `max_tokens` on newer models; OpenAI-compatible proxies behind a custom baseUrl may not know the new name.
  protected override maxOutputTokensParam(): 'max_tokens' | 'max_completion_tokens' {
    return new URL(this.baseUrl).hostname === 'api.openai.com' ? 'max_completion_tokens' : 'max_tokens';
  }

  // gpt-6.x rejects function tools on /v1/chat/completions; route them to /v1/responses.
  protected override streamingEndpointPath(): string {
    return this.usesResponsesApi() ? '/responses' : super.streamingEndpointPath();
  }

  override async streamChat(
    messages: ContextManagedLLMMessage[],
    tools: LLMToolDef[],
    options: StreamChatOptions,
  ): Promise<LLMToolCall[]> {
    if (!this.usesResponsesApi()) {
      return super.streamChat(messages, tools, options);
    }
    return streamOpenAIResponses(
      {
        providerName: this.providerName,
        model: this.model,
        debug: (message, meta) => this.logger.debug(message, meta),
        warn: (message) => this.logger.warn(message),
        fetchStream: (body, signal, timeoutMs) => this.fetchStreamingResponse(body, signal, timeoutMs),
        buildHttpError: (status, statusText, text) => this.buildHttpError(status, statusText, text),
        normalizeThrownError: (err) => this.normalizeThrownError(err),
        parseStructuredOutput: (raw, structured) => this.parseStructuredOutput(raw, structured),
      },
      messages,
      tools,
      options,
    );
  }

  private usesResponsesApi(): boolean {
    return usesOpenAIResponsesApi(this.baseUrl, this.model);
  }
}
