import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { resolveLlmProviderBaseUrl } from '../../common/utils/llm-provider-http.util';
import { CredentialsService } from '../credentials/credentials.service';
import { ImageConfigService } from '../image/image-config.service';

/** A saved key may only be sent to OpenAI itself, so proxies and compatible endpoints do not qualify. */
function isOpenAiEndpoint(provider: string, baseUrl: string | undefined): boolean {
  if (provider !== 'openai') return false;
  try {
    const url = new URL(resolveLlmProviderBaseUrl(provider, baseUrl));
    return url.protocol === 'https:' && url.hostname === 'api.openai.com';
  } catch {
    return false;
  }
}

function usable(apiKey: string | null | undefined): apiKey is string {
  return typeof apiKey === 'string' && apiKey.trim().length > 0 && apiKey !== 'mock';
}

/**
 * Finds an OpenAI API key the user has already configured, whatever model the chat runs on:
 * active LLM credential, any other saved OpenAI credential, image settings, then the .env LLM config.
 */
@Injectable()
export class OpenAiVideoKeyService {
  constructor(
    private readonly credentials: CredentialsService,
    private readonly imageConfig: ImageConfigService,
    private readonly config: ConfigService,
  ) {}

  async resolve(): Promise<string | null> {
    const activeId = await this.credentials.getActiveCredentialId();
    const saved = await this.credentials.findAll();
    saved.sort((a, b) => Number(b.id === activeId) - Number(a.id === activeId));
    for (const credential of saved) {
      if (!isOpenAiEndpoint(credential.provider, credential.baseUrl)) continue;
      const apiKey = await this.credentials.getApiKey(credential.id);
      if (usable(apiKey)) return apiKey.trim();
    }

    const image = await this.imageConfig.getConfig();
    if (isOpenAiEndpoint(image.provider, image.baseUrl)) {
      const apiKey = await this.imageConfig.getApiKey();
      if (usable(apiKey)) return apiKey.trim();
    }

    const envProvider = this.config.get<string>('LLM_PROVIDER', '').trim() || 'openai';
    const envKey = this.config.get<string>('LLM_API_KEY', '').trim();
    const envBaseUrl = this.config.get<string>('LLM_BASE_URL', '').trim();
    return isOpenAiEndpoint(envProvider, envBaseUrl) && usable(envKey) ? envKey : null;
  }
}
