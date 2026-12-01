import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AppSettingsService } from '../../database/app-settings.service';
import { DuckDuckGoBlockedError, parseDuckDuckGoHtml } from './duckduckgo-search';
import { TimeoutSettingsService } from '../credentials/timeout-settings.service';

export type SearchProvider = 'perplexity' | 'perplexity-openrouter' | 'local-http' | 'duckduckgo';

export const DEFAULT_LOCAL_SEARCH_URL = 'http://127.0.0.1:3792';
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

const PERPLEXITY_URL = 'https://api.perplexity.ai/chat/completions';
const OPENROUTER_URL = 'https://openrouter.ai/api/v1/chat/completions';
export interface SearchResult {
  answer: string;
  citations: string[];
  model: string;
  provider: SearchProvider;
}

interface ChatCompletionResponse {
  choices: Array<{ message: { content: string } }>;
  citations?: string[];
  model?: string;
}

interface LocalSearchResponse {
  provider?: string;
  summary?: string;
  answerMarkdown?: string;
  sources?: Array<{ url?: string }>;
}

@Injectable()
export class WebSearchService {
  private readonly logger = new Logger(WebSearchService.name);

  constructor(
    private readonly configService: ConfigService,
    private readonly appSettings: AppSettingsService,
    private readonly timeoutSettings: TimeoutSettingsService,
  ) {}

  async getConfig(): Promise<{ provider: SearchProvider; apiKey: string | null; explicit: boolean }> {
    const storedProvider = await this.appSettings.get('search.provider');
    const storedApiKey = await this.appSettings.get('search.api_key');

    const chosen =
      (storedProvider as SearchProvider | null) ||
      (this.configService.get<string>('PERPLEXITY_PROVIDER') as SearchProvider | undefined) ||
      null;
    const provider: SearchProvider = chosen ?? 'perplexity';

    const apiKey =
      storedApiKey ??
      this.configService.get<string>('PERPLEXITY_API_KEY', '') ??
      null;

    return { provider, apiKey: apiKey || null, explicit: chosen !== null };
  }

  async getBaseUrl(): Promise<string> {
    const stored = await this.appSettings.get('search.base_url');
    return (
      stored ||
      this.configService.get<string>('KALIO_WEB_SEARCH_URL', DEFAULT_LOCAL_SEARCH_URL) ||
      DEFAULT_LOCAL_SEARCH_URL
    );
  }

  /**
   * Explicit choice wins. Otherwise: key set -> Perplexity; local service
   * answering within 1 s -> local-http; else built-in DuckDuckGo.
   */
  async resolveProvider(): Promise<{ provider: SearchProvider; apiKey: string | null; auto: boolean }> {
    const { provider, apiKey, explicit } = await this.getConfig();
    if (explicit) return { provider, apiKey, auto: false };
    if (apiKey) return { provider, apiKey, auto: true };
    return { provider: (await this.probeLocal()) ? 'local-http' : 'duckduckgo', apiKey: null, auto: true };
  }

  async search(query: string): Promise<SearchResult> {
    const { provider, apiKey } = await this.resolveProvider();

    if (provider === 'local-http') return this.searchLocal(query);
    if (provider === 'duckduckgo') return this.searchDuckDuckGo(query);

    if (!apiKey) {
      let localError: unknown;
      try {
        return await this.searchLocal(query);
      } catch (err) {
        localError = err;
      }
      const detail = localError instanceof Error ? localError.message : String(localError);
      throw new Error(
        'Web search not configured. Either add an API key in Settings → Web Search, ' +
          'or start the local mcp-web-search service (`cd E:/Projekty/mcp-web-search; npm run start:http`). ' +
          ('Local service failed: ' + detail),
      );
    }

    const url = provider === 'perplexity-openrouter' ? OPENROUTER_URL : PERPLEXITY_URL;
    const model = provider === 'perplexity-openrouter' ? 'perplexity/sonar' : 'sonar';
    const timeoutMs = await this.timeoutSettings.getWebSearchTimeoutMs();

    this.logger.debug(`[web_search] query=${query.slice(0, 80)} provider=${provider}`);

    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        messages: [
          {
            role: 'system',
            content:
              'You are a helpful search assistant. Provide concise, factual answers with sources.',
          },
          { role: 'user', content: query },
        ],
        max_tokens: 2048,
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (!response.ok) {
      const text = await response.text().catch(() => '');
      throw new Error(`Search API error ${response.status}: ${text.slice(0, 300)}`);
    }

    const data = (await response.json()) as ChatCompletionResponse;

    return {
      answer: data.choices?.[0]?.message?.content ?? '',
      citations: data.citations ?? [],
      model: data.model ?? model,
      provider,
    };
  }

  private async localOrigin(): Promise<string> {
    const base = await this.getBaseUrl();
    let parsed: URL;
    try {
      parsed = new URL(base);
    } catch {
      throw new Error('Invalid local search URL: ' + base);
    }
    if (!LOOPBACK_HOSTS.has(parsed.hostname)) {
      throw new Error('Local search URL must be a loopback host (127.0.0.1, localhost or ::1): ' + base);
    }
    return parsed.origin;
  }

  private async probeLocal(): Promise<boolean> {
    try {
      const response = await fetch((await this.localOrigin()) + '/api/health', {
        signal: AbortSignal.timeout(1000),
      });
      return response.ok;
    } catch {
      return false;
    }
  }

  private async searchDuckDuckGo(query: string): Promise<SearchResult> {
    const timeoutMs = await this.timeoutSettings.getWebSearchTimeoutMs();
    this.logger.debug('[web_search] query=' + query.slice(0, 80) + ' provider=duckduckgo');
    const response = await fetch('https://html.duckduckgo.com/html/', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'User-Agent': 'Mozilla/5.0 (compatible; Kalio)',
      },
      body: new URLSearchParams({ q: query }).toString(),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const html = response.status === 429 || response.status === 202 ? '' : await response.text();
    if (response.status === 429 || response.status === 202 || /anomaly/i.test(html)) {
      throw new DuckDuckGoBlockedError(
        'DuckDuckGo blocked or rate-limited the request (HTTP ' + response.status + '). ' +
          'Try again later, or add an API key in Settings → Web Search / start mcp-web-search.',
      );
    }
    if (!response.ok) throw new Error('DuckDuckGo error ' + response.status);
    const results = parseDuckDuckGoHtml(html, 8);
    const dash = String.fromCharCode(0x2014);
    return {
      answer: results
        .map((r, i) => (i + 1) + '. [' + r.title + '](' + r.url + ')' + (r.snippet ? ' ' + dash + ' ' + r.snippet : ''))
        .join('\n'),
      citations: results.map((r) => r.url),
      model: 'duckduckgo-html',
      provider: 'duckduckgo',
    };
  }

  private async searchLocal(query: string): Promise<SearchResult> {
    const origin = await this.localOrigin();
    const timeoutMs = await this.timeoutSettings.getWebSearchTimeoutMs();
    this.logger.debug('[web_search] query=' + query.slice(0, 80) + ' provider=local-http');

    const response = await fetch(origin + '/api/search', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) {
      const text = await response.text().catch(() => '');
      throw new Error('Search API error ' + response.status + ': ' + text.slice(0, 300));
    }
    const data = (await response.json()) as LocalSearchResponse;
    return {
      answer: data.answerMarkdown || data.summary || '',
      citations: (data.sources ?? []).map((s) => s.url).filter((u): u is string => !!u),
      model: 'mcp-web-search:' + (data.provider ?? 'unknown'),
      provider: 'local-http',
    };
  }
}
