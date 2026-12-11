import { BaseOpenAICompatibleProvider } from './base-openai-compatible.provider';

export class OpenAIProvider extends BaseOpenAICompatibleProvider {
  constructor(apiKey: string, model = 'gpt-4o-mini', baseUrl?: string) {
    super('OpenAI', apiKey, model, baseUrl);
  }

  // api.openai.com rejects `max_tokens` on newer models; OpenAI-compatible proxies behind a custom baseUrl may not know the new name.
  protected override maxOutputTokensParam(): 'max_tokens' | 'max_completion_tokens' {
    return new URL(this.baseUrl).hostname === 'api.openai.com' ? 'max_completion_tokens' : 'max_tokens';
  }
}
