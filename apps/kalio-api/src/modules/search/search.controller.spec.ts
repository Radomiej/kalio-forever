import { describe, it, expect, vi, beforeEach } from 'vitest';
import { SearchController } from './search.controller';

function makeWebSearch(config = { provider: 'perplexity' as const, apiKey: 'sk-test1234' }) {
  return {
    getConfig: vi.fn().mockResolvedValue(config),
    search: vi.fn().mockResolvedValue('some results'),
    resolveProvider: vi.fn().mockResolvedValue({ provider: 'perplexity', apiKey: null, auto: false }),
    getBaseUrl: vi.fn().mockResolvedValue('http://127.0.0.1:3792'),
  };
}

function makeAppSettings() {
  return {
    set: vi.fn().mockResolvedValue(undefined),
  };
}

describe('SearchController', () => {
  let controller: SearchController;
  let webSearch: ReturnType<typeof makeWebSearch>;
  let appSettings: ReturnType<typeof makeAppSettings>;

  beforeEach(() => {
    webSearch = makeWebSearch();
    appSettings = makeAppSettings();
    controller = new SearchController(webSearch as never, appSettings as never);
  });

  describe('getConfig()', () => {
    it('returns provider with masked api key', async () => {
      const result = await controller.getConfig();
      expect(result.provider).toBe('perplexity');
      expect(result.configured).toBe(true);
      expect(result.apiKeyMasked).toMatch(/^sk-test/);
    });

    it('returns configured=false when no api key', async () => {
      webSearch.getConfig.mockResolvedValue({ provider: 'perplexity', apiKey: null });
      const result = await controller.getConfig();
      expect(result.configured).toBe(false);
      expect(result.apiKeyMasked).toBeNull();
    });
  });

  describe('local-http', () => {
    it('is configured without an API key and reports the base URL', async () => {
      webSearch.getConfig.mockResolvedValue({ provider: 'local-http' as never, apiKey: null });
      webSearch.resolveProvider.mockResolvedValue({ provider: 'local-http', apiKey: null, auto: false });
      const result = await controller.getConfig();
      expect(result.configured).toBe(true);
      expect(result.apiKeyMasked).toBeNull();
      expect(result.baseUrl).toBe('http://127.0.0.1:3792');
    });

    it('saves the base URL when provided', async () => {
      await controller.setConfig({ provider: 'local-http', baseUrl: 'http://localhost:4000' });
      expect(appSettings.set).toHaveBeenCalledWith('search.base_url', 'http://localhost:4000');
    });
  });

  describe('effective provider', () => {
    it('reports the auto-resolved provider and treats a keyless one as configured', async () => {
      webSearch.getConfig.mockResolvedValue({ provider: 'perplexity', apiKey: null });
      webSearch.resolveProvider.mockResolvedValue({ provider: 'duckduckgo', apiKey: null, auto: true });
      const result = await controller.getConfig();
      expect(result.effectiveProvider).toBe('duckduckgo');
      expect(result.automatic).toBe(true);
      expect(result.configured).toBe(true);
    });
  });

  describe('setConfig()', () => {
    it('saves provider and apiKey then returns config', async () => {
      const result = await controller.setConfig({ provider: 'perplexity', apiKey: 'sk-newkey' });
      expect(appSettings.set).toHaveBeenCalledWith('search.provider', 'perplexity');
      expect(appSettings.set).toHaveBeenCalledWith('search.api_key', 'sk-newkey');
      expect(result.provider).toBe('perplexity');
    });

    it('only saves provider when no apiKey provided', async () => {
      await controller.setConfig({ provider: 'perplexity' });
      expect(appSettings.set).toHaveBeenCalledTimes(1);
      expect(appSettings.set).toHaveBeenCalledWith('search.provider', 'perplexity');
    });
  });

  describe('testConnection()', () => {
    it('returns ok=true when search succeeds', async () => {
      const result = await controller.testConnection();
      expect(webSearch.search).toHaveBeenCalled();
      expect(result).toEqual({ ok: true });
    });

    it('returns ok=false when search throws', async () => {
      webSearch.search.mockRejectedValue(new Error('API error'));
      const result = await controller.testConnection();
      expect(result).toEqual({ ok: false, error: 'API error' });
    });

    it('handles non-Error exceptions', async () => {
      webSearch.search.mockRejectedValue('string error');
      const result = await controller.testConnection();
      expect(result).toEqual({ ok: false, error: 'string error' });
    });
  });
});
