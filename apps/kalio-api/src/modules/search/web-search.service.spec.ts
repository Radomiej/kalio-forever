import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { WebSearchService } from './web-search.service';

function makeService(
  dbProvider: string | null,
  dbApiKey: string | null,
  envProvider = 'perplexity',
  envApiKey = '',
  webSearchTimeoutMs = 120_000,
  dbBaseUrl: string | null = null,
  envBaseUrl = '',
) {
  const appSettings = {
    get: vi.fn().mockImplementation((key: string) => {
      if (key === 'search.provider') return Promise.resolve(dbProvider);
      if (key === 'search.api_key') return Promise.resolve(dbApiKey);
      if (key === 'search.base_url') return Promise.resolve(dbBaseUrl);
      return Promise.resolve(null);
    }),
  };
  const configService = {
    get: vi.fn().mockImplementation((key: string, def?: string) => {
      if (key === 'PERPLEXITY_PROVIDER') return envProvider;
      if (key === 'PERPLEXITY_API_KEY') return envApiKey;
      if (key === 'KALIO_WEB_SEARCH_URL') return envBaseUrl || def;
      return def ?? '';
    }),
  };
  const timeoutSettings = {
    getWebSearchTimeoutMs: vi.fn().mockResolvedValue(webSearchTimeoutMs),
  };
  return new WebSearchService(configService as never, appSettings as never, timeoutSettings as never);
}

describe('WebSearchService', () => {
  describe('getConfig()', () => {
    it('returns stored DB provider and apiKey when set', async () => {
      const svc = makeService('perplexity-openrouter', 'db-api-key');
      const cfg = await svc.getConfig();
      expect(cfg.provider).toBe('perplexity-openrouter');
      expect(cfg.apiKey).toBe('db-api-key');
    });

    it('falls back to env provider when DB has none', async () => {
      const svc = makeService(null, null, 'perplexity', 'env-key');
      const cfg = await svc.getConfig();
      expect(cfg.provider).toBe('perplexity');
      expect(cfg.apiKey).toBe('env-key');
    });

    it('returns null apiKey when no key configured', async () => {
      const svc = makeService(null, null, 'perplexity', '');
      const cfg = await svc.getConfig();
      expect(cfg.apiKey).toBeNull();
    });

    it('returns null apiKey when DB key is empty string', async () => {
      const svc = makeService('perplexity', '', 'perplexity', '');
      const cfg = await svc.getConfig();
      expect(cfg.apiKey).toBeNull();
    });

    it('defaults to perplexity provider when nothing is set', async () => {
      const svc = makeService(null, null, undefined as unknown as string, '');
      const cfg = await svc.getConfig();
      expect(cfg.provider).toBe('perplexity');
    });
  });

  describe('search()', () => {
    let svc: WebSearchService;

    beforeEach(() => {
      svc = makeService('perplexity', 'test-api-key');
    });

    it('throws when no API key configured', async () => {
      vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('connect ECONNREFUSED')));
      const noKeySvc = makeService(null, null, 'perplexity', '');
      await expect(noKeySvc.search('test query')).rejects.toThrow(
        'Web search not configured',
      );
      vi.unstubAllGlobals();
    });

    it('calls perplexity URL for perplexity provider', async () => {
      const fetchMock = vi.fn().mockResolvedValue({
        ok: true,
        json: () => Promise.resolve({
          choices: [{ message: { content: 'answer text' } }],
          citations: ['https://example.com'],
          model: 'sonar',
        }),
      });
      vi.stubGlobal('fetch', fetchMock);

      const result = await svc.search('what is TypeScript?');
      expect(result.answer).toBe('answer text');
      expect(result.citations).toEqual(['https://example.com']);
      expect(result.provider).toBe('perplexity');
      expect(fetchMock).toHaveBeenCalledWith(
        'https://api.perplexity.ai/chat/completions',
        expect.objectContaining({ method: 'POST' }),
      );
      vi.unstubAllGlobals();
    });

    it('calls openrouter URL for perplexity-openrouter provider', async () => {
      const svcOR = makeService('perplexity-openrouter', 'or-key');
      const fetchMock = vi.fn().mockResolvedValue({
        ok: true,
        json: () => Promise.resolve({
          choices: [{ message: { content: 'openrouter answer' } }],
          citations: [],
          model: 'perplexity/sonar',
        }),
      });
      vi.stubGlobal('fetch', fetchMock);

      const result = await svcOR.search('what is AI?');
      expect(result.provider).toBe('perplexity-openrouter');
      expect(fetchMock).toHaveBeenCalledWith(
        'https://openrouter.ai/api/v1/chat/completions',
        expect.anything(),
      );
      vi.unstubAllGlobals();
    });

    it('throws on non-ok HTTP response', async () => {
      const fetchMock = vi.fn().mockResolvedValue({
        ok: false,
        status: 401,
        text: () => Promise.resolve('Unauthorized'),
      });
      vi.stubGlobal('fetch', fetchMock);

      await expect(svc.search('query')).rejects.toThrow('Search API error 401');
      vi.unstubAllGlobals();
    });

    it('returns empty answer and citations when response fields missing', async () => {
      const fetchMock = vi.fn().mockResolvedValue({
        ok: true,
        json: () => Promise.resolve({ choices: [] }),
      });
      vi.stubGlobal('fetch', fetchMock);

      const result = await svc.search('query');
      expect(result.answer).toBe('');
      expect(result.citations).toEqual([]);
      vi.unstubAllGlobals();
    });

    it('uses configured web search timeout', async () => {
      const timeoutSpy = vi.spyOn(AbortSignal, 'timeout');
      const fetchMock = vi.fn().mockResolvedValue({
        ok: true,
        json: () => Promise.resolve({
          choices: [{ message: { content: 'answer text' } }],
          citations: [],
          model: 'sonar',
        }),
      });
      vi.stubGlobal('fetch', fetchMock);
      const timeoutSvc = makeService('perplexity', 'test-api-key', 'perplexity', '', 180_000);

      await timeoutSvc.search('long web query');

      expect(timeoutSpy).toHaveBeenCalledWith(180_000);
      vi.unstubAllGlobals();
      timeoutSpy.mockRestore();
    });
  });

  describe('local-http provider', () => {
    const localResponse = {
      query: 'q',
      provider: 'perplexity',
      cached: false,
      summary: 'short summary',
      answerMarkdown: 'full **answer**',
      sources: [{ title: 'A', url: 'https://a.example' }, { title: 'B', url: 'https://b.example' }],
    };
    const okFetch = (body: unknown = localResponse) =>
      vi.fn().mockResolvedValue({ ok: true, json: () => Promise.resolve(body) });

    it('maps the response and needs no API key', async () => {
      const fetchMock = okFetch();
      vi.stubGlobal('fetch', fetchMock);
      const svc = makeService('local-http', null);

      const result = await svc.search('hello');

      expect(result).toEqual({
        answer: 'full **answer**',
        citations: ['https://a.example', 'https://b.example'],
        model: 'mcp-web-search:perplexity',
        provider: 'local-http',
      });
      expect(fetchMock).toHaveBeenCalledWith(
        'http://127.0.0.1:3792/api/search',
        expect.objectContaining({ method: 'POST', body: JSON.stringify({ query: 'hello' }) }),
      );
      vi.unstubAllGlobals();
    });

    it('falls back to summary when answerMarkdown is missing', async () => {
      vi.stubGlobal('fetch', okFetch({ ...localResponse, answerMarkdown: undefined }));
      const result = await makeService('local-http', null).search('q');
      expect(result.answer).toBe('short summary');
      vi.unstubAllGlobals();
    });

    it('prefers the stored base URL over env and default', async () => {
      const fetchMock = okFetch();
      vi.stubGlobal('fetch', fetchMock);
      const svc = makeService('local-http', null, 'perplexity', '', 120_000, 'http://localhost:4000/', 'http://127.0.0.1:5000');
      await svc.search('q');
      expect(fetchMock.mock.calls[0][0]).toBe('http://localhost:4000/api/search');
      vi.unstubAllGlobals();
    });

    it('uses env base URL when no stored one', async () => {
      const fetchMock = okFetch();
      vi.stubGlobal('fetch', fetchMock);
      const svc = makeService('local-http', null, 'perplexity', '', 120_000, null, 'http://[::1]:5000');
      await svc.search('q');
      expect(fetchMock.mock.calls[0][0]).toBe('http://[::1]:5000/api/search');
      vi.unstubAllGlobals();
    });

    it('rejects non-loopback hosts without calling fetch', async () => {
      const fetchMock = okFetch();
      vi.stubGlobal('fetch', fetchMock);
      const svc = makeService('local-http', null, 'perplexity', '', 120_000, 'http://evil.example:3792');
      await expect(svc.search('q')).rejects.toThrow(/loopback/i);
      expect(fetchMock).not.toHaveBeenCalled();
      vi.unstubAllGlobals();
    });

    it('uses configured web search timeout', async () => {
      const timeoutSpy = vi.spyOn(AbortSignal, 'timeout');
      vi.stubGlobal('fetch', okFetch());
      await makeService('local-http', null, 'perplexity', '', 90_000).search('q');
      expect(timeoutSpy).toHaveBeenCalledWith(90_000);
      vi.unstubAllGlobals();
      timeoutSpy.mockRestore();
    });

    it('throws on non-ok response', async () => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500, text: () => Promise.resolve('boom') }));
      await expect(makeService('local-http', null).search('q')).rejects.toThrow('Search API error 500');
      vi.unstubAllGlobals();
    });
  });

  describe('automatic local fallback when no key', () => {
    it('uses the local service when it answers', async () => {
      const fetchMock = vi.fn().mockResolvedValue({
        ok: true,
        json: () => Promise.resolve({ summary: 's', answerMarkdown: 'a', provider: 'jina', sources: [{ url: 'https://x.example' }] }),
      });
      vi.stubGlobal('fetch', fetchMock);
      const result = await makeService('perplexity', null, 'perplexity', '').search('q');
      expect(result.provider).toBe('local-http');
      expect(result.model).toBe('mcp-web-search:jina');
      expect(fetchMock).toHaveBeenCalledTimes(1);
      vi.unstubAllGlobals();
    });

    it('names both options when the local service is down', async () => {
      vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('connect ECONNREFUSED')));
      const err = await makeService('perplexity', null, 'perplexity', '').search('q').catch((e: Error) => e);
      expect((err as Error).message).toContain('Settings → Web Search');
      expect((err as Error).message).toContain('npm run start:http');
      expect((err as Error).message).toContain('ECONNREFUSED');
      vi.unstubAllGlobals();
    });

    it('does not try local when a key is set', async () => {
      const fetchMock = vi.fn().mockResolvedValue({
        ok: true,
        json: () => Promise.resolve({ choices: [{ message: { content: 'x' } }] }),
      });
      vi.stubGlobal('fetch', fetchMock);
      await makeService('perplexity', 'key').search('q');
      expect(fetchMock.mock.calls[0][0]).toBe('https://api.perplexity.ai/chat/completions');
      vi.unstubAllGlobals();
    });
  });

  describe('duckduckgo provider and automatic resolution', () => {
    const ddgHtml = readFileSync(join(__dirname, '__fixtures__', 'ddg-results.html'), 'utf8');
    const ddgOk = { ok: true, status: 200, text: () => Promise.resolve(ddgHtml) };
    const localHealthy = { ok: true, status: 200, json: () => Promise.resolve({ ok: true }) };
    const route = (handlers: { health?: unknown; ddg?: unknown; search?: unknown }) =>
      vi.fn().mockImplementation((url: string) => {
        if (url.includes('duckduckgo.com')) return Promise.resolve(handlers.ddg);
        if (url.endsWith('/api/health')) {
          return handlers.health instanceof Error ? Promise.reject(handlers.health) : Promise.resolve(handlers.health);
        }
        return Promise.resolve(handlers.search);
      });

    it('explicit duckduckgo maps results to a markdown list and citations', async () => {
      const fetchMock = route({ ddg: ddgOk });
      vi.stubGlobal('fetch', fetchMock);
      const result = await makeService('duckduckgo', null).search('typescript generics');
      expect(result.provider).toBe('duckduckgo');
      expect(result.model).toBe('duckduckgo-html');
      expect(result.citations).toEqual([
        'https://www.typescriptlang.org/docs/handbook/generics.html',
        'https://example.org/direct?x=1',
        'https://no-snippet.example/',
      ]);
      expect(result.answer).toContain('1. [Documentation - Generics](https://www.typescriptlang.org/docs/handbook/generics.html)');
      expect(fetchMock).toHaveBeenCalledTimes(1);
      vi.unstubAllGlobals();
    });

    it.each([[429], [202]])('status %i is a clear blocked error and is not retried', async (status) => {
      const fetchMock = route({ ddg: { ok: status === 202, status, text: () => Promise.resolve('<html>x</html>') } });
      vi.stubGlobal('fetch', fetchMock);
      await expect(makeService('duckduckgo', null).search('q')).rejects.toThrow(/DuckDuckGo.*(blocked|rate)/i);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      vi.unstubAllGlobals();
    });

    it('an anomaly page with status 200 is a blocked error', async () => {
      vi.stubGlobal('fetch', route({ ddg: { ok: true, status: 200, text: () => Promise.resolve('<div class="anomaly-modal">') } }));
      await expect(makeService('duckduckgo', null).search('q')).rejects.toThrow(/blocked/i);
      vi.unstubAllGlobals();
    });

    it('auto: uses Perplexity when a key is set', async () => {
      const fetchMock = route({ search: { ok: true, json: () => Promise.resolve({ choices: [{ message: { content: 'x' } }] }) } });
      vi.stubGlobal('fetch', fetchMock);
      const svc = makeService(null, 'key', '');
      expect((await svc.resolveProvider()).provider).toBe('perplexity');
      await svc.search('q');
      expect(fetchMock.mock.calls[0][0]).toBe('https://api.perplexity.ai/chat/completions');
      vi.unstubAllGlobals();
    });

    it('auto: uses local-http when no key and the service answers the health probe', async () => {
      const fetchMock = route({ health: localHealthy, search: { ok: true, json: () => Promise.resolve({ answerMarkdown: 'a', provider: 'jina', sources: [] }) } });
      vi.stubGlobal('fetch', fetchMock);
      const result = await makeService(null, null, '').search('q');
      expect(result.provider).toBe('local-http');
      vi.unstubAllGlobals();
    });

    it('auto: falls back to duckduckgo when the local probe fails', async () => {
      vi.stubGlobal('fetch', route({ health: new Error('ECONNREFUSED'), ddg: ddgOk }));
      const svc = makeService(null, null, '');
      expect((await svc.resolveProvider()).provider).toBe('duckduckgo');
      expect((await svc.search('q')).provider).toBe('duckduckgo');
      vi.unstubAllGlobals();
    });

    it('auto: probes with a ~1s timeout', async () => {
      const timeoutSpy = vi.spyOn(AbortSignal, 'timeout');
      vi.stubGlobal('fetch', route({ health: new Error('x'), ddg: ddgOk }));
      await makeService(null, null, '').resolveProvider();
      expect(timeoutSpy).toHaveBeenCalledWith(1000);
      vi.unstubAllGlobals();
      timeoutSpy.mockRestore();
    });

    it('an explicit provider choice wins over auto resolution (no probe)', async () => {
      const fetchMock = route({ health: localHealthy });
      vi.stubGlobal('fetch', fetchMock);
      const resolved = await makeService('duckduckgo', null).resolveProvider();
      expect(resolved).toMatchObject({ provider: 'duckduckgo', auto: false });
      expect(fetchMock).not.toHaveBeenCalled();
      vi.unstubAllGlobals();
    });
  });});
