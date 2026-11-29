import { Controller, Get, Put, Post, Body, HttpCode, HttpStatus } from '@nestjs/common';
import { WebSearchService, type SearchProvider } from './web-search.service';
import { AppSettingsService } from '../../database/app-settings.service';

interface SearchConfigDto {
  provider: SearchProvider;
  apiKey?: string;
  baseUrl?: string;
}

interface SearchConfig {
  provider: SearchProvider;
  configured: boolean;
  apiKeyMasked: string | null;
  baseUrl: string;
  effectiveProvider: SearchProvider;
  automatic: boolean;
}

@Controller('search')
export class SearchController {
  constructor(
    private readonly webSearch: WebSearchService,
    private readonly appSettings: AppSettingsService,
  ) {}

  @Get('config')
  async getConfig(): Promise<SearchConfig> {
    return this.readConfig();
  }

  @Put('config')
  async setConfig(@Body() dto: SearchConfigDto): Promise<SearchConfig> {
    await this.appSettings.set('search.provider', dto.provider);
    if (dto.apiKey) {
      await this.appSettings.set('search.api_key', dto.apiKey);
    }
    if (dto.baseUrl) {
      await this.appSettings.set('search.base_url', dto.baseUrl);
    }
    return this.readConfig();
  }

  @Post('test')
  @HttpCode(HttpStatus.OK)
  async testConnection(): Promise<{ ok: boolean; error?: string }> {
    try {
      await this.webSearch.search('ping test — respond with one word');
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  private async readConfig(): Promise<SearchConfig> {
    const { provider, apiKey } = await this.webSearch.getConfig();
    const effective = await this.webSearch.resolveProvider();
    return {
      provider,
      configured: !!apiKey || effective.provider === 'local-http' || effective.provider === 'duckduckgo',
      effectiveProvider: effective.provider,
      automatic: effective.auto,
      apiKeyMasked: apiKey ? `${apiKey.slice(0, 8)}…` : null,
      baseUrl: await this.webSearch.getBaseUrl(),
    };
  }
}
