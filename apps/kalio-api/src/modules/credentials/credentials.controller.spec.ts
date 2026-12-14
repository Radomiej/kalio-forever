import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { INestApplication } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import { CredentialsController } from './credentials.controller';
import { CredentialsService } from './credentials.service';
import { TimeoutSettingsService } from './timeout-settings.service';
import { LLMService } from '../llm/llm.service';
import { ProviderAgentCheckService } from '../llm/provider-agent-check.service';
import { CredentialsRuntimeController } from '../llm/credentials-runtime.controller';
import type { Credential, CreateCredentialDto } from '@kalio/types';
import { buildProviderCompatHeaders, resolveLlmProviderBaseUrl } from '../../common/utils/llm-provider-http.util';

function makeCredential(overrides: Partial<Credential> = {}): Credential {
  return {
    id: 'cred-1',
    name: 'Test Cred',
    provider: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o',
    createdAt: 1000000,
    ...overrides,
  };
}

describe('CredentialsController', () => {
  let controller: CredentialsController;
  let runtimeController: CredentialsRuntimeController;
  let app: INestApplication | null = null;
  const mockService = {
    findAll: vi.fn(),
    create: vi.fn(),
    remove: vi.fn(),
    getActiveCredentialId: vi.fn(),
    setActiveCredential: vi.fn(),
    clearActiveCredential: vi.fn(),
    getContextWindowSize: vi.fn(),
    setContextWindowSize: vi.fn(),
    getMaxToolAttempts: vi.fn(),
    setMaxToolAttempts: vi.fn(),
    getToolImageInput: vi.fn(),
    setToolImageInput: vi.fn(),
    getGenerationSettings: vi.fn(),
    setGenerationSettings: vi.fn(),
    getConversationTitleSettings: vi.fn(),
    setConversationTitleSettings: vi.fn(),
    getModelsForCredential: vi.fn(),
    updateModel: vi.fn(),
    getApiKey: vi.fn(),
    getProviderConfigForCredential: vi.fn(),
  };
  const mockTimeoutSettings = {
    getTimeoutSettings: vi.fn(),
    setTimeoutSettings: vi.fn(),
    getProviderTimeoutMs: vi.fn(),
  };
  const mockLLMService = {
    streamChatWithConfig: vi.fn().mockResolvedValue([]),
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      controllers: [CredentialsController, CredentialsRuntimeController],
      providers: [
        { provide: CredentialsService, useValue: mockService },
        { provide: TimeoutSettingsService, useValue: mockTimeoutSettings },
        { provide: LLMService, useValue: mockLLMService },
        ProviderAgentCheckService,
      ],
    }).compile();

    controller = module.get(CredentialsController);
    runtimeController = module.get(CredentialsRuntimeController);
    vi.clearAllMocks();
    mockTimeoutSettings.getTimeoutSettings.mockResolvedValue({
      webSearchTimeoutMs: 120000,
      providerLocalTimeoutMs: 3000,
      providerRemoteTimeoutMs: 15000,
    });
    mockTimeoutSettings.getProviderTimeoutMs.mockResolvedValue(15000);
  });

  afterEach(async () => {
    if (app) {
      await app.close();
      app = null;
    }
  });

  describe('findAll()', () => {
    it('returns all credentials', async () => {
      const creds = [makeCredential()];
      mockService.findAll.mockResolvedValue(creds);
      expect(await controller.findAll()).toBe(creds);
    });
  });

  describe('create()', () => {
    it('creates and returns a credential', async () => {
      const dto: CreateCredentialDto = { name: 'My Key', provider: 'openai', apiKey: 'sk-test', model: 'gpt-4o' };
      const cred = makeCredential();
      mockService.create.mockResolvedValue(cred);
      expect(await controller.create(dto)).toBe(cred);
      expect(mockService.create).toHaveBeenCalledWith(dto);
    });
  });

  describe('remove()', () => {
    it('calls service.remove and returns void', async () => {
      mockService.remove.mockResolvedValue(undefined);
      await controller.remove('cred-1');
      expect(mockService.remove).toHaveBeenCalledWith('cred-1');
    });
  });

  describe('getActive()', () => {
    it('returns credentialId when active is set', async () => {
      mockService.getActiveCredentialId.mockResolvedValue('cred-1');
      const result = await controller.getActive();
      expect(result).toEqual({ credentialId: 'cred-1' });
    });

    it('returns null when no active credential', async () => {
      mockService.getActiveCredentialId.mockResolvedValue(null);
      const result = await controller.getActive();
      expect(result).toEqual({ credentialId: null });
    });
  });

  describe('testCompletionById()', () => {
    it('runs a server-side completion smoke test through the shared LLM service without exposing the API key', async () => {
      mockService.findAll.mockResolvedValue([makeCredential({ provider: 'xiaomimimo', model: 'mimo-v2.5-pro', baseUrl: undefined })]);
      mockService.getApiKey.mockResolvedValue('xiao-completion-key');

      const result = await runtimeController.testCompletionById('cred-1');

      expect(result).toEqual(expect.objectContaining({
        ok: true,
        latencyMs: expect.any(Number),
        mode: 'runtime_smoke',
        provider: 'xiaomimimo',
        model: 'mimo-v2.5-pro',
        source: 'db',
      }));
      expect(mockService.getApiKey).toHaveBeenCalledWith('cred-1');
      expect(mockLLMService.streamChatWithConfig).toHaveBeenCalledWith(
        expect.objectContaining({
          provider: 'xiaomimimo',
          apiKey: 'xiao-completion-key',
          model: 'mimo-v2.5-pro',
        }),
        expect.any(Array),
        expect.any(Array),
        expect.objectContaining({
          sessionId: 'credential-completion-test-session',
          messageId: 'credential-completion-test-msg',
        }),
      );
    });

    it('uses a runtime-shaped completion smoke instead of a trivial ping', async () => {
      mockService.findAll.mockResolvedValue([makeCredential({ provider: 'mock', model: 'mock' })]);
      mockService.getApiKey.mockResolvedValue('mock');

      const result = await runtimeController.testCompletionById('cred-1');

      expect(result.mode).toBe('runtime_smoke');
      expect(result.ok).toBe(true);
      const [, messages, tools] = mockLLMService.streamChatWithConfig.mock.calls[0] ?? [];
      expect(messages).toEqual(expect.arrayContaining([
        expect.objectContaining({ role: 'system', content: expect.stringContaining('Kalio LLM runtime smoke-test') }),
        expect.objectContaining({ role: 'user', content: expect.stringContaining('bounded Kalio runtime readiness smoke') }),
      ]));
      expect(JSON.stringify(messages)).not.toContain('TurboProject2');
      expect(JSON.stringify(messages)).not.toContain('Paid Xiaomi orchestrator proof');
      expect(tools).toEqual([
        expect.objectContaining({ name: 'runtime_smoke_tool' }),
      ]);
    });

    it('can smoke-test a requested model without mutating the saved credential model', async () => {
      mockService.findAll.mockResolvedValue([makeCredential({ provider: 'xiaomimimo', model: 'mimo-v2.5', baseUrl: undefined })]);
      mockService.getApiKey.mockResolvedValue('xiao-completion-key');

      const result = await runtimeController.testCompletionById('cred-1', { model: 'mimo-v2.5-pro' });

      expect(result).toEqual(expect.objectContaining({
        ok: true,
        provider: 'xiaomimimo',
        model: 'mimo-v2.5-pro',
      }));
      expect(mockLLMService.streamChatWithConfig).toHaveBeenCalledWith(
        expect.objectContaining({
          provider: 'xiaomimimo',
          model: 'mimo-v2.5-pro',
        }),
        expect.any(Array),
        expect.any(Array),
        expect.any(Object),
      );
    });

    it('passes a bounded output token limit to the provider runtime', async () => {
      mockService.findAll.mockResolvedValue([makeCredential({ provider: 'openrouter', model: 'tencent/hy3' })]);
      mockService.getApiKey.mockResolvedValue('openrouter-test-key');

      const result = await runtimeController.testCompletionById('cred-1', { maxOutputTokens: 64 });

      expect(result.ok).toBe(true);
      expect(mockLLMService.streamChatWithConfig).toHaveBeenCalledWith(
        expect.any(Object),
        expect.any(Array),
        expect.any(Array),
        expect.objectContaining({ maxOutputTokens: 64 }),
      );
    });

    it('rejects an unbounded completion smoke token limit before calling the provider', async () => {
      mockService.findAll.mockResolvedValue([makeCredential({ provider: 'openrouter', model: 'tencent/hy3' })]);
      mockService.getApiKey.mockResolvedValue('openrouter-test-key');

      const result = await runtimeController.testCompletionById('cred-1', { maxOutputTokens: 4096 });

      expect(result).toEqual(expect.objectContaining({
        ok: false,
        error: 'maxOutputTokens must be an integer between 1 and 256',
      }));
      expect(mockLLMService.streamChatWithConfig).not.toHaveBeenCalled();
    });

    it('can smoke-test a requested model even when the saved credential model is empty', async () => {
      mockService.findAll.mockResolvedValue([makeCredential({ provider: 'xiaomimimo', model: '', baseUrl: undefined })]);
      mockService.getApiKey.mockResolvedValue('xiao-completion-key');

      const result = await runtimeController.testCompletionById('cred-1', { model: 'mimo-v2.5-pro' });

      expect(result).toEqual(expect.objectContaining({
        ok: true,
        provider: 'xiaomimimo',
        model: 'mimo-v2.5-pro',
      }));
      expect(mockLLMService.streamChatWithConfig).toHaveBeenCalledWith(
        expect.objectContaining({
          provider: 'xiaomimimo',
          model: 'mimo-v2.5-pro',
        }),
        expect.any(Array),
        expect.any(Array),
        expect.any(Object),
      );
    });

    it('fails the completion smoke test when a non-local credential has no server-side API key', async () => {
      mockService.findAll.mockResolvedValue([makeCredential({ provider: 'openai' })]);
      mockService.getApiKey.mockResolvedValue('');

      const result = await runtimeController.testCompletionById('cred-1');

      expect(result).toEqual(expect.objectContaining({
        ok: false,
        mode: 'runtime_smoke',
        error: 'API key not available',
      }));
    });

    it('keeps credential identity in completion smoke failures for audit readiness', async () => {
      mockService.findAll.mockResolvedValue([makeCredential({ provider: 'xiaomimimo', model: 'mimo-v2.5', baseUrl: undefined })]);
      mockService.getApiKey.mockResolvedValue('xiao-completion-key');
      mockLLMService.streamChatWithConfig.mockRejectedValueOnce(new Error('451 Unavailable For Legal Reasons'));

      const result = await runtimeController.testCompletionById('cred-1');

      expect(result).toEqual(expect.objectContaining({
        ok: false,
        mode: 'runtime_smoke',
        provider: 'xiaomimimo',
        model: 'mimo-v2.5',
        source: 'db',
        error: '451 Unavailable For Legal Reasons',
      }));
    });
  });

  describe('setActive()', () => {
    it('calls service.setActiveCredential and returns void', async () => {
      mockService.setActiveCredential.mockResolvedValue(undefined);
      await controller.setActive('cred-1');
      expect(mockService.setActiveCredential).toHaveBeenCalledWith('cred-1');
    });
  });

  describe('clearActive()', () => {
    it('calls service.clearActiveCredential and returns void', async () => {
      mockService.clearActiveCredential.mockResolvedValue(undefined);
      await controller.clearActive();
      expect(mockService.clearActiveCredential).toHaveBeenCalled();
    });

    it('routes DELETE /credentials/active to clearActiveCredential instead of remove(id)', async () => {
      const module: TestingModule = await Test.createTestingModule({
        controllers: [CredentialsController, CredentialsRuntimeController],
        providers: [
          { provide: CredentialsService, useValue: mockService },
          { provide: TimeoutSettingsService, useValue: mockTimeoutSettings },
          { provide: LLMService, useValue: mockLLMService },
          ProviderAgentCheckService,
        ],
      }).compile();

      app = module.createNestApplication();
      await app.init();
      await app.listen(0);

      const address = app.getHttpServer().address();
      const port = typeof address === 'string' ? Number.parseInt(address.split(':').at(-1) ?? '0', 10) : address.port;

      mockService.clearActiveCredential.mockResolvedValue(undefined);
      mockService.remove.mockResolvedValue(undefined);

      const response = await fetch(`http://127.0.0.1:${port}/credentials/active`, {
        method: 'DELETE',
      });

      expect(response.status).toBe(204);
      expect(mockService.clearActiveCredential).toHaveBeenCalledTimes(1);
      expect(mockService.remove).not.toHaveBeenCalled();
    });

    it('REGRESSION: routes POST /credentials/test to testConnection instead of testById', async () => {
      const module: TestingModule = await Test.createTestingModule({
        controllers: [CredentialsController, CredentialsRuntimeController],
        providers: [
          { provide: CredentialsService, useValue: mockService },
          { provide: TimeoutSettingsService, useValue: mockTimeoutSettings },
          { provide: LLMService, useValue: mockLLMService },
          ProviderAgentCheckService,
        ],
      }).compile();

      app = module.createNestApplication();
      await app.init();
      await app.listen(0);

      const address = app.getHttpServer().address();
      const port = typeof address === 'string' ? Number.parseInt(address.split(':').at(-1) ?? '0', 10) : address.port;

      mockService.findAll.mockResolvedValue([]);
      mockLLMService.streamChatWithConfig.mockResolvedValueOnce([{ id: 'c1', name: 'kalio_check_tool', args: { text: 'ok' } }]);

      const response = await fetch(`http://127.0.0.1:${port}/credentials/test`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider: 'mock', apiKey: 'mock', model: 'mock' }),
      });

      expect(response.ok).toBe(true);
      await expect(response.json()).resolves.toEqual(
        expect.objectContaining({ ok: true, latencyMs: expect.any(Number) }),
      );
      expect(mockService.findAll).not.toHaveBeenCalled();
    });
  });

  describe('settings endpoints - HTTP integration pass', () => {
    async function startHttpApp(): Promise<number> {
      const module: TestingModule = await Test.createTestingModule({
        controllers: [CredentialsController, CredentialsRuntimeController],
        providers: [
          { provide: CredentialsService, useValue: mockService },
          { provide: TimeoutSettingsService, useValue: mockTimeoutSettings },
          { provide: LLMService, useValue: mockLLMService },
          ProviderAgentCheckService,
        ],
      }).compile();

      app = module.createNestApplication();
      await app.init();
      await app.listen(0);

      const address = app.getHttpServer().address();
      return typeof address === 'string'
        ? Number.parseInt(address.split(':').at(-1) ?? '0', 10)
        : address.port;
    }

    it('serves the settings GET routes over HTTP with the expected payloads', async () => {
      mockService.getContextWindowSize.mockResolvedValue(128000);
      mockService.getMaxToolAttempts.mockResolvedValue(12);
      mockService.getGenerationSettings.mockResolvedValue({ temperature: 0.8, maxTokens: 2048 });
      mockService.getConversationTitleSettings.mockResolvedValue({ autoRenameEnabled: true, renameEveryReplies: 4 });
      mockTimeoutSettings.getTimeoutSettings.mockResolvedValue({
        webSearchTimeoutMs: 180000,
        providerLocalTimeoutMs: 5000,
        providerRemoteTimeoutMs: 20000,
      });

      const port = await startHttpApp();

      const [contextWindowRes, maxToolAttemptsRes, generationRes, conversationTitleRes, toolTimeoutsRes] = await Promise.all([
        fetch(`http://127.0.0.1:${port}/credentials/settings/context-window`),
        fetch(`http://127.0.0.1:${port}/credentials/settings/max-tool-attempts`),
        fetch(`http://127.0.0.1:${port}/credentials/settings/generation`),
        fetch(`http://127.0.0.1:${port}/credentials/settings/conversation-title`),
        fetch(`http://127.0.0.1:${port}/credentials/settings/tool-timeouts`),
      ]);

      expect(contextWindowRes.status).toBe(200);
      await expect(contextWindowRes.json()).resolves.toEqual({ size: 128000 });

      expect(maxToolAttemptsRes.status).toBe(200);
      await expect(maxToolAttemptsRes.json()).resolves.toEqual({ size: 12 });

      expect(generationRes.status).toBe(200);
      await expect(generationRes.json()).resolves.toEqual({ temperature: 0.8, maxTokens: 2048 });

      expect(conversationTitleRes.status).toBe(200);
      await expect(conversationTitleRes.json()).resolves.toEqual({ autoRenameEnabled: true, renameEveryReplies: 4 });

      expect(toolTimeoutsRes.status).toBe(200);
      await expect(toolTimeoutsRes.json()).resolves.toEqual({
        webSearchTimeoutMs: 180000,
        providerLocalTimeoutMs: 5000,
        providerRemoteTimeoutMs: 20000,
      });
    });

    it('routes the settings PUT endpoints over HTTP to the correct services', async () => {
      mockService.setContextWindowSize.mockResolvedValue(undefined);
      mockService.setMaxToolAttempts.mockResolvedValue(undefined);
      mockService.setGenerationSettings.mockResolvedValue(undefined);
      mockService.setConversationTitleSettings.mockResolvedValue(undefined);
      mockTimeoutSettings.setTimeoutSettings.mockResolvedValue(undefined);

      const port = await startHttpApp();

      const [contextWindowRes, maxToolAttemptsRes, generationRes, conversationTitleRes, toolTimeoutsRes] = await Promise.all([
        fetch(`http://127.0.0.1:${port}/credentials/settings/context-window`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ size: 64000 }),
        }),
        fetch(`http://127.0.0.1:${port}/credentials/settings/max-tool-attempts`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ size: 16 }),
        }),
        fetch(`http://127.0.0.1:${port}/credentials/settings/generation`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ temperature: 0.9, maxTokens: 1024 }),
        }),
        fetch(`http://127.0.0.1:${port}/credentials/settings/conversation-title`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ autoRenameEnabled: true, renameEveryReplies: 6 }),
        }),
        fetch(`http://127.0.0.1:${port}/credentials/settings/tool-timeouts`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ providerRemoteTimeoutMs: 25000 }),
        }),
      ]);

      expect(contextWindowRes.status).toBe(204);
      expect(maxToolAttemptsRes.status).toBe(204);
      expect(generationRes.status).toBe(204);
      expect(conversationTitleRes.status).toBe(204);
      expect(toolTimeoutsRes.status).toBe(204);

      expect(mockService.setContextWindowSize).toHaveBeenCalledWith(64000);
      expect(mockService.setMaxToolAttempts).toHaveBeenCalledWith(16);
      expect(mockService.setGenerationSettings).toHaveBeenCalledWith({ temperature: 0.9, maxTokens: 1024 });
      expect(mockService.setConversationTitleSettings).toHaveBeenCalledWith({ autoRenameEnabled: true, renameEveryReplies: 6 });
      expect(mockTimeoutSettings.setTimeoutSettings).toHaveBeenCalledWith({ providerRemoteTimeoutMs: 25000 });
    });

    it('reads the tool image input mode without its timestamp and accepts only auto or off', async () => {
      mockService.getToolImageInput.mockResolvedValue({ mode: 'off', updatedAt: 123 });
      mockService.setToolImageInput.mockResolvedValue(undefined);
      const port = await startHttpApp();
      const url = `http://127.0.0.1:${port}/credentials/settings/tool-image-input`;
      const put = (body: unknown) => fetch(url, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

      const read = await fetch(url);
      expect(read.status).toBe(200);
      await expect(read.json()).resolves.toEqual({ mode: 'off' });
      expect((await put({ mode: 'auto' })).status).toBe(204);
      expect(mockService.setToolImageInput).toHaveBeenCalledWith('auto');
      expect((await put({ mode: 'on' })).status).toBe(400);
      expect((await put({})).status).toBe(400);
      expect(mockService.setToolImageInput).toHaveBeenCalledTimes(1);
    });
  });

  describe('getContextWindow()', () => {
    it('returns context window size', async () => {
      mockService.getContextWindowSize.mockResolvedValue(128000);
      const result = await controller.getContextWindow();
      expect(result).toEqual({ size: 128000 });
    });
  });

  describe('setContextWindow()', () => {
    it('calls setContextWindowSize', async () => {
      mockService.setContextWindowSize.mockResolvedValue(undefined);
      await controller.setContextWindow({ size: 64000 });
      expect(mockService.setContextWindowSize).toHaveBeenCalledWith(64000);
    });
  });

  describe('getMaxToolAttempts()', () => {
    it('returns max tool attempts size', async () => {
      mockService.getMaxToolAttempts.mockResolvedValue(25);
      const result = await controller.getMaxToolAttempts();
      expect(result).toEqual({ size: 25 });
    });
  });

  describe('setMaxToolAttempts()', () => {
    it('calls setMaxToolAttempts', async () => {
      mockService.setMaxToolAttempts.mockResolvedValue(undefined);
      await controller.setMaxToolAttempts({ size: 30 });
      expect(mockService.setMaxToolAttempts).toHaveBeenCalledWith(30);
    });
  });

  describe('tool timeout settings', () => {
    it('returns current timeout settings', async () => {
      mockTimeoutSettings.getTimeoutSettings.mockResolvedValue({
        webSearchTimeoutMs: 120000,
        providerLocalTimeoutMs: 3000,
        providerRemoteTimeoutMs: 15000,
      });

      await expect(controller.getToolTimeouts()).resolves.toEqual({
        webSearchTimeoutMs: 120000,
        providerLocalTimeoutMs: 3000,
        providerRemoteTimeoutMs: 15000,
      });
    });

    it('updates tool timeout settings', async () => {
      mockTimeoutSettings.setTimeoutSettings.mockResolvedValue(undefined);

      await controller.setToolTimeouts({ webSearchTimeoutMs: 180000 });

      expect(mockTimeoutSettings.setTimeoutSettings).toHaveBeenCalledWith({
        webSearchTimeoutMs: 180000,
      });
    });

    it('rejects empty tool timeout updates', async () => {
      await expect(controller.setToolTimeouts({})).rejects.toThrow();
    });
  });

  describe('getGenerationSettings()', () => {
    it('returns generation settings', async () => {
      const settings = { temperature: 0.7, maxTokens: 4096 };
      mockService.getGenerationSettings.mockResolvedValue(settings);
      const result = await controller.getGenerationSettings();
      expect(result).toBe(settings);
    });
  });

  describe('setGenerationSettings()', () => {
    it('calls service with provided settings', async () => {
      mockService.setGenerationSettings.mockResolvedValue(undefined);
      await controller.setGenerationSettings({ temperature: 0.9, maxTokens: 2048 });
      expect(mockService.setGenerationSettings).toHaveBeenCalledWith({ temperature: 0.9, maxTokens: 2048 });
    });
  });

  describe('conversation title settings', () => {
    it('returns conversation title settings', async () => {
      const settings = { autoRenameEnabled: true, renameEveryReplies: 4 };
      mockService.getConversationTitleSettings.mockResolvedValue(settings);
      const result = await controller.getConversationTitleSettings();
      expect(result).toBe(settings);
    });

    it('calls service with provided conversation title settings', async () => {
      mockService.setConversationTitleSettings.mockResolvedValue(undefined);
      await controller.setConversationTitleSettings({ autoRenameEnabled: true, renameEveryReplies: 6 });
      expect(mockService.setConversationTitleSettings).toHaveBeenCalledWith({ autoRenameEnabled: true, renameEveryReplies: 6 });
    });
  });

  describe('getModels()', () => {
    it('returns model list for credential', async () => {
      mockService.getModelsForCredential.mockResolvedValue(['gpt-4o', 'gpt-3.5-turbo']);
      const result = await controller.getModels('cred-1');
      expect(result).toEqual({ models: ['gpt-4o', 'gpt-3.5-turbo'] });
    });
  });

  describe('updateModel()', () => {
    it('updates model and returns updated credential', async () => {
      const updated = makeCredential({ model: 'gpt-4-turbo' });
      mockService.updateModel.mockResolvedValue(updated);
      const result = await controller.updateModel('cred-1', { model: 'gpt-4-turbo' });
      expect(result).toBe(updated);
      expect(mockService.updateModel).toHaveBeenCalledWith('cred-1', 'gpt-4-turbo');
    });
  });

  describe('testById()', () => {
    it('returns ok=false when credential not found', async () => {
      mockService.findAll.mockResolvedValue([]);
      const result = await controller.testById('missing-id');
      expect(result.ok).toBe(false);
      expect(result.error).toContain('not found');
    });

    it('returns ok=false when apiKey not available', async () => {
      const cred = makeCredential();
      mockService.findAll.mockResolvedValue([cred]);
      mockService.getApiKey.mockResolvedValue(null);
      const result = await controller.testById('cred-1');
      expect(result.ok).toBe(false);
      expect(result.error).toContain('API key not available');
    });

    it('allows local providers to be tested without an apiKey', async () => {
      const cred = makeCredential({
        provider: 'bitnet',
        baseUrl: 'http://localhost:8080/v1',
      });
      mockService.findAll.mockResolvedValue([cred]);
      mockService.getApiKey.mockResolvedValue(null);
      const originalFetch = globalThis.fetch;
      globalThis.fetch = vi.fn().mockResolvedValue({
        ok: true,
        json: () => Promise.resolve({ data: [{ id: 'bitnet-b1.58-2b-4t' }] }),
      });

      try {
        const result = await controller.testById('cred-1');
        expect(result.ok).toBe(true);
        expect(result.modelCount).toBe(1);
        expect(mockTimeoutSettings.getProviderTimeoutMs).toHaveBeenCalledWith(true);
      } finally {
        globalThis.fetch = originalFetch;
      }
    });

    it('returns ok=false on fetch failure', async () => {
      const cred = {
        ...makeCredential(),
        provider: 'custom',
        baseUrl: 'http://localhost:1234',
      } as unknown as Credential;
      mockService.findAll.mockResolvedValue([cred]);
      mockService.getApiKey.mockResolvedValue('sk-test');
      const originalFetch = globalThis.fetch;
      globalThis.fetch = vi.fn().mockRejectedValue(new Error('network error'));

      try {
        const result = await controller.testById('cred-1');
        expect(result.ok).toBe(false);
        expect(result.error).toContain('network error');
        expect(mockTimeoutSettings.getProviderTimeoutMs).toHaveBeenCalledWith(true);
      } finally {
        globalThis.fetch = originalFetch;
      }
    });

    it('uses the shared Xiaomi Roo Code identity for /models probe', async () => {
      mockService.findAll.mockResolvedValue([makeCredential({ provider: 'xiaomimimo', baseUrl: undefined })]);
      mockService.getApiKey.mockResolvedValue('xiao-test-key');
      const originalFetch = globalThis.fetch;
      const compatibleHeaders = buildProviderCompatHeaders('xiaomimimo', 'xiao-test-key');

      globalThis.fetch = vi.fn().mockResolvedValue({
        ok: true,
        json: () => Promise.resolve({ data: [{ id: 'mimo-v2.5-pro' }] }),
      });
      try {
        const result = await controller.testById('cred-1');

        expect(result).toEqual(expect.objectContaining({
          ok: true,
          latencyMs: expect.any(Number),
          modelCount: 1,
        }));
        expect(globalThis.fetch).toHaveBeenCalledOnce();
        expect(globalThis.fetch).toHaveBeenCalledWith(
          `${resolveLlmProviderBaseUrl('xiaomimimo')}/models`,
          expect.objectContaining({
            headers: expect.objectContaining({
              ...compatibleHeaders,
            }),
          }),
        );
      } finally {
        globalThis.fetch = originalFetch;
      }
    });

    it('returns a local validation error for custom providers without baseUrl and does not call upstream', async () => {
      const cred = makeCredential({
        provider: 'custom',
        baseUrl: undefined,
      });
      mockService.findAll.mockResolvedValue([cred]);
      mockService.getApiKey.mockResolvedValue('sk-test');
      const originalFetch = globalThis.fetch;
      globalThis.fetch = vi.fn();

      try {
        const result = await controller.testById('cred-1');

        expect(result).toEqual(expect.objectContaining({
          ok: false,
          error: 'baseUrl is required for custom or unrecognized providers',
        }));
        expect(globalThis.fetch).not.toHaveBeenCalled();
      } finally {
        globalThis.fetch = originalFetch;
      }
    });

    it('uses remote timeout for remote providers', async () => {
      const cred = makeCredential({
        provider: 'openai',
        baseUrl: 'https://api.openai.com/v1',
      });
      mockService.findAll.mockResolvedValue([cred]);
      mockService.getApiKey.mockResolvedValue('sk-test');
      const originalFetch = globalThis.fetch;
      globalThis.fetch = vi.fn().mockRejectedValue(new Error('network error'));

      try {
        const result = await controller.testById('cred-1');
        expect(result.ok).toBe(false);
        expect(mockTimeoutSettings.getProviderTimeoutMs).toHaveBeenCalledWith(false);
      } finally {
        globalThis.fetch = originalFetch;
      }
    });
  });

  describe('testAgentById()', () => {
    it('returns a not-found checklist when the credential or its key cannot be resolved', async () => {
      mockService.getProviderConfigForCredential.mockResolvedValue(null);
      const result = await runtimeController.testAgentById('missing');
      expect(result.ok).toBe(false);
      expect(result.checks.keyValid.error).toContain('not found');
      expect(mockLLMService.streamChatWithConfig).not.toHaveBeenCalled();
    });

    it('runs the agent-path checklist with the stored provider config (mock provider, no network)', async () => {
      mockService.getProviderConfigForCredential.mockResolvedValue({ provider: 'mock', apiKey: '', model: 'mock' });
      mockLLMService.streamChatWithConfig.mockResolvedValueOnce([{ id: 'c1', name: 'kalio_check_tool', args: { text: 'ok' } }]);
      const result = await runtimeController.testAgentById('cred-1');
      expect(result.ok).toBe(true);
      expect(result.checks.toolCalling).toEqual({ ok: true });
    });
  });

  describe('testConnection()', () => {
    it('returns a local validation error for custom providers without baseUrl', async () => {
      const result = await runtimeController.testConnection({
        provider: 'custom',
        apiKey: 'sk-test',
        model: 'custom-model',
      });

      expect(result).toEqual(expect.objectContaining({
        ok: false,
        error: 'baseUrl is required for custom or unrecognized providers',
      }));
      expect(mockLLMService.streamChatWithConfig).not.toHaveBeenCalled();
    });

    it('returns ok=false on LLM stream failure', async () => {
      mockLLMService.streamChatWithConfig.mockRejectedValueOnce(new Error('stream failure'));
      const result = await runtimeController.testConnection({
        provider: 'mock',
        apiKey: 'bad-key',
        model: 'mock',
      });
      expect(result.ok).toBe(false);
      expect(result.error).toContain('stream failure');
      expect(mockLLMService.streamChatWithConfig).toHaveBeenCalledWith(
        expect.objectContaining({
          provider: 'mock',
          apiKey: 'bad-key',
          model: 'mock',
        }),
        expect.arrayContaining([expect.objectContaining({ role: 'user' })]),
        [expect.objectContaining({ name: 'kalio_check_tool' })],
        expect.objectContaining({ maxOutputTokens: 1024 }),
      );
      expect(result.checks.chat).toEqual({ ok: false, error: 'stream failure' });
      expect(result.checks.toolCalling).toEqual({ ok: false, skipped: true });
    });
  });
  it('accepts a standalone LLM request timeout update', async () => {
    await controller.setToolTimeouts({ providerRequestTimeoutMs: 600000 });
    expect(mockTimeoutSettings.setTimeoutSettings).toHaveBeenCalledWith({ providerRequestTimeoutMs: 600000 });
  });

});
