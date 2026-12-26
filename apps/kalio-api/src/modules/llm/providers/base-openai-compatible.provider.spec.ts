import { describe, it, expect, vi, beforeEach } from 'vitest';
import { BaseOpenAICompatibleProvider } from './base-openai-compatible.provider';
import { OpenRouterProvider } from './openrouter.provider';
import { XiaomiMiMoProvider } from './xiaomimimo.provider';
import { CometAPIProvider } from './cometapi.provider';
import type { LLMMessage, LLMStreamChunk } from '@kalio/types';

// Regression test for: Silent JSON parse error in streaming
// Issue: Empty catch block at line 98 that silently ignores parse errors
// AGENTS.md rule: "No empty catch... Log the error AND rethrow or handle explicitly"

describe('BaseOpenAICompatibleProvider', () => {
  let provider: BaseOpenAICompatibleProvider;
  let mockFetch: ReturnType<typeof vi.fn>;
  let mockLogger: { warn: ReturnType<typeof vi.fn>; debug: ReturnType<typeof vi.fn> };

  beforeEach(() => {
    mockLogger = {
      warn: vi.fn(),
      debug: vi.fn(),
    };
    provider = new BaseOpenAICompatibleProvider('TestProvider', 'test-key', 'gpt-4', 'https://api.test.com');
    // Replace the logger
    (provider as any).logger = mockLogger;
    mockFetch = vi.fn();
    global.fetch = mockFetch;
  });

  describe('C2: a stream that ends early', () => {
    const run = async (...parts: string[]) => {
      const text: string[] = [];
      mockFetch.mockResolvedValueOnce({ ok: true, status: 200, body: new ReadableStream({
        start(controller) { parts.forEach((part) => controller.enqueue(new TextEncoder().encode(part))); controller.close(); },
      }) });
      const calls = provider.streamChat([{ role: 'user', content: 'x' }], [], { sessionId: 's', messageId: 'm',
        onChunk: (chunk: LLMStreamChunk) => { if (chunk.delta) text.push(chunk.delta); } });
      return calls.then(() => ({ text: text.join('') }), (error: { code: string; message: string }) => ({ text: text.join(''), code: error.code, message: error.message }));
    };
    const delta = (content: string, finish: string | null = null) =>
      `data: ${JSON.stringify({ choices: [{ delta: { content }, finish_reason: finish }] })}\n\n`;

    it('fails instead of passing half an answer off as finished', async () => {
      expect(await run(delta('Half an'))).toMatchObject({ text: 'Half an', code: 'LLM_PROVIDER_DOWN', message: expect.stringContaining('before the answer was finished') });
      expect(await run(delta('Half an'), 'data: {"choices":[{"del')).toMatchObject({ code: 'LLM_PROVIDER_DOWN' });
    });
    it('accepts either end marker, also without a final line break', async () => {
      expect(await run(delta('Whole', 'stop'))).toEqual({ text: 'Whole' });
      expect(await run(delta('Whole'), 'data: [DONE]')).toEqual({ text: 'Whole' });
      expect(await run(delta('Whole', 'stop').trimEnd())).toEqual({ text: 'Whole' });
    });
    it('reports an error that the provider sends inside the stream', async () => {
      expect(await run(delta('Half'), 'data: {"error":{"code":502,"message":"upstream died"},"choices":[{"delta":{"content":""},"finish_reason":"error"}]}\n\n', 'data: [DONE]\n\n'))
        .toMatchObject({ text: 'Half', message: expect.stringContaining('upstream died') });
    });
  });

  describe('streamChat - JSON Parse Error Logging (REGRESSION TEST)', () => {
    it('should log warning when SSE data JSON parse fails', async () => {
      // Arrange
      const messages: LLMMessage[] = [{ role: 'user', content: 'test' }];
      const tools: Array<{ name: string; description: string; parameters: Record<string, unknown> }> = [];
      const onChunk = vi.fn();
      const sessionId = 'sess-123';
      const messageId = 'msg-456';

      const mockStream = new ReadableStream({
        async start(controller) {
          const encoder = new TextEncoder();
          // Send malformed JSON
          controller.enqueue(encoder.encode('data: {invalid json}\n\n'));
          controller.enqueue(encoder.encode('data: [DONE]\n\n'));
          controller.close();
        },
      });

      mockFetch.mockResolvedValueOnce({
        ok: true,
        body: mockStream,
      });

      // Act
      await provider.streamChat(messages, tools, { sessionId, messageId, onChunk });

      // Assert
      // FIXED: Implementation now logs a warning when SSE data JSON parse fails
      expect(mockLogger.warn).toHaveBeenCalledWith(
        expect.stringContaining('Failed to parse SSE chunk'),
      );
    });

    it('should continue streaming after JSON parse error', async () => {
      // Arrange
      const messages: LLMMessage[] = [{ role: 'user', content: 'test' }];
      const tools: Array<{ name: string; description: string; parameters: Record<string, unknown> }> = [];
      const onChunk = vi.fn();
      const sessionId = 'sess-123';
      const messageId = 'msg-456';

      const mockStream = new ReadableStream({
        async start(controller) {
          const encoder = new TextEncoder();
          // Send malformed JSON
          controller.enqueue(encoder.encode('data: {invalid}\n\n'));
          // Send valid data after error
          controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"Hello"}}]}\n\n'));
          controller.enqueue(encoder.encode('data: [DONE]\n\n'));
          controller.close();
        },
      });

      mockFetch.mockResolvedValueOnce({
        ok: true,
        body: mockStream,
      });

      // Act
      await provider.streamChat(messages, tools, { sessionId, messageId, onChunk });

      // Assert
      // Should log the error but continue processing valid data
      expect(mockLogger.warn).toHaveBeenCalled();
      expect(onChunk).toHaveBeenCalledWith(
        expect.objectContaining({
          delta: 'Hello',
          done: false,
        }),
      );
    });
  });

  describe('buildHeaders()', () => {
    it('sends provider-native json_schema response_format and returns parsed structured output', async () => {
      const messages: LLMMessage[] = [{ role: 'user', content: 'route this' }];
      const tools: Array<{ name: string; description: string; parameters: Record<string, unknown> }> = [];
      const structuredOutput = {
        name: 'architecture_router_output',
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            nextAction: { const: 'route_to' },
            targetNodeId: { type: 'string' },
          },
          required: ['nextAction', 'targetNodeId'],
        },
        strict: true,
      };
      const onStructuredOutput = vi.fn();
      const mockStream = new ReadableStream({
        start(controller) {
          const encoder = new TextEncoder();
          controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"{\\"nextAction\\":\\"route_to\\","}}]}\n\n'));
          controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"\\"targetNodeId\\":\\"implementer\\"}"}}]}\n\n'));
          controller.enqueue(encoder.encode('data: [DONE]\n\n'));
          controller.close();
        },
      });

      mockFetch.mockResolvedValueOnce({
        ok: true,
        body: mockStream,
      });

      await provider.streamChat(messages, tools, {
        sessionId: 'sess-123',
        messageId: 'msg-456',
        onChunk: vi.fn(),
        structuredOutput,
        onStructuredOutput,
      });

      const requestInit = mockFetch.mock.calls[0]?.[1] as RequestInit | undefined;
      const body = JSON.parse(String(requestInit?.body)) as Record<string, unknown>;

      expect(body['response_format']).toEqual({
        type: 'json_schema',
        json_schema: structuredOutput,
      });
      expect(onStructuredOutput).toHaveBeenCalledWith({
        nextAction: 'route_to',
        targetNodeId: 'implementer',
      });
    });

    it('omits tools when Comet structured output capability forbids combining them', async () => {
      const comet = new CometAPIProvider('test-key', 'deepseek-v4-flash', 'https://api.test.com');
      const structuredOutput = {
        name: 'architecture_router_output',
        schema: {
          type: 'object',
          properties: { nextAction: { const: 'finalize' } },
          required: ['nextAction'],
        },
        strict: true,
      };
      const mockStream = new ReadableStream({
        start(controller) {
          const encoder = new TextEncoder();
          controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"{\\"nextAction\\":\\"finalize\\"}"}}]}\n\n'));
          controller.enqueue(encoder.encode('data: [DONE]\n\n'));
          controller.close();
        },
      });
      mockFetch.mockResolvedValueOnce({ ok: true, body: mockStream });

      await comet.streamChat(
        [{ role: 'user', content: 'route this' }],
        [{ name: 'route', description: 'Route work', parameters: { type: 'object' } }],
        {
          sessionId: 'sess-comet',
          messageId: 'msg-comet',
          onChunk: vi.fn(),
          structuredOutput,
          onStructuredOutput: vi.fn(),
        },
      );

      const requestInit = mockFetch.mock.calls[0]?.[1] as RequestInit | undefined;
      const body = JSON.parse(String(requestInit?.body)) as Record<string, unknown>;
      expect(body['response_format']).toEqual({ type: 'json_schema', json_schema: structuredOutput });
      expect(body['tools']).toBeUndefined();
    });

    it('extracts fenced structured JSON from model prose when it matches the requested schema', async () => {
      const messages: LLMMessage[] = [{ role: 'user', content: 'route this' }];
      const tools: Array<{ name: string; description: string; parameters: Record<string, unknown> }> = [];
      const structuredOutput = {
        name: 'architecture_router_output',
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            nextAction: { const: 'route_to' },
            targetNodeId: { type: 'string' },
          },
          required: ['nextAction', 'targetNodeId'],
        },
        strict: true,
      };
      const onStructuredOutput = vi.fn();
      const mockStream = new ReadableStream({
        start(controller) {
          const encoder = new TextEncoder();
          controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"I will return JSON now.\\n```json\\n"}}]}\n\n'));
          controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"{\\"nextAction\\":\\"route_to\\",\\"targetNodeId\\":\\"researcher\\"}\\n```"}}]}\n\n'));
          controller.enqueue(encoder.encode('data: [DONE]\n\n'));
          controller.close();
        },
      });

      mockFetch.mockResolvedValueOnce({
        ok: true,
        body: mockStream,
      });

      await provider.streamChat(messages, tools, {
        sessionId: 'sess-123',
        messageId: 'msg-456',
        onChunk: vi.fn(),
        structuredOutput,
        onStructuredOutput,
      });

      expect(onStructuredOutput).toHaveBeenCalledWith({
        nextAction: 'route_to',
        targetNodeId: 'researcher',
      });
    });

    it('rejects structured JSON that does not match the requested schema', async () => {
      const messages: LLMMessage[] = [{ role: 'user', content: 'route this' }];
      const tools: Array<{ name: string; description: string; parameters: Record<string, unknown> }> = [];
      const structuredOutput = {
        name: 'architecture_router_output',
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            nextAction: { const: 'route_to' },
            targetNodeId: { type: 'string' },
          },
          required: ['nextAction', 'targetNodeId'],
        },
        strict: true,
      };
      const mockStream = new ReadableStream({
        start(controller) {
          const encoder = new TextEncoder();
          controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"{\\"nextAction\\":\\"route_to\\"}"}}]}\n\n'));
          controller.enqueue(encoder.encode('data: [DONE]\n\n'));
          controller.close();
        },
      });

      mockFetch.mockResolvedValueOnce({
        ok: true,
        body: mockStream,
      });

      await expect(provider.streamChat(messages, tools, {
        sessionId: 'sess-123',
        messageId: 'msg-456',
        onChunk: vi.fn(),
        structuredOutput,
        onStructuredOutput: vi.fn(),
      })).rejects.toMatchObject({ code: 'LLM_BAD_STRUCTURED_OUTPUT' });
    });

    it('unwraps a known structured-output root only when the nested value matches the requested schema', async () => {
      const messages: LLMMessage[] = [{ role: 'user', content: 'route this' }];
      const tools: Array<{ name: string; description: string; parameters: Record<string, unknown> }> = [];
      const structuredOutput = {
        name: 'architecture_router_output',
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            nextAction: { const: 'route_to' },
            targetNodeId: { type: 'string' },
          },
          required: ['nextAction', 'targetNodeId'],
        },
        strict: true,
      };
      const onStructuredOutput = vi.fn();
      const mockStream = new ReadableStream({
        start(controller) {
          const encoder = new TextEncoder();
          controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"{\\"routerOutput\\":{\\"nextAction\\":\\"route_to\\",\\"targetNodeId\\":\\"implementer\\"}}"}}]}\n\n'));
          controller.enqueue(encoder.encode('data: [DONE]\n\n'));
          controller.close();
        },
      });

      mockFetch.mockResolvedValueOnce({
        ok: true,
        body: mockStream,
      });

      await provider.streamChat(messages, tools, {
        sessionId: 'sess-123',
        messageId: 'msg-456',
        onChunk: vi.fn(),
        structuredOutput,
        onStructuredOutput,
      });

      expect(onStructuredOutput).toHaveBeenCalledWith({
        nextAction: 'route_to',
        targetNodeId: 'implementer',
      });
    });

    it('asks OpenRouter to require providers that honor structured output parameters', async () => {
      const messages: LLMMessage[] = [{ role: 'user', content: 'route this' }];
      const tools: Array<{ name: string; description: string; parameters: Record<string, unknown> }> = [];
      const structuredOutput = {
        name: 'architecture_router_output',
        schema: {
          type: 'object',
          properties: { nextAction: { const: 'finalize' } },
          required: ['nextAction'],
        },
        strict: true,
      };
      const openRouterProvider = new OpenRouterProvider('test-key', 'xiaomi/mimo-v2.5', 'https://api.test.com');
      (openRouterProvider as unknown as { logger: typeof mockLogger }).logger = mockLogger;
      const mockStream = new ReadableStream({
        start(controller) {
          const encoder = new TextEncoder();
          controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"{\\"nextAction\\":\\"finalize\\"}"}}]}\n\n'));
          controller.enqueue(encoder.encode('data: [DONE]\n\n'));
          controller.close();
        },
      });

      mockFetch.mockResolvedValueOnce({
        ok: true,
        body: mockStream,
      });

      await openRouterProvider.streamChat(messages, tools, {
        sessionId: 'sess-123',
        messageId: 'msg-456',
        onChunk: vi.fn(),
        structuredOutput,
        onStructuredOutput: vi.fn(),
      });

      const requestInit = mockFetch.mock.calls[0]?.[1] as RequestInit | undefined;
      const body = JSON.parse(String(requestInit?.body)) as Record<string, unknown>;

      expect(body['provider']).toEqual({ require_parameters: true });
    });

    it('sends the per-request output token limit to OpenAI-compatible providers', async () => {
      const messages: LLMMessage[] = [{ role: 'user', content: 'return ok' }];
      const mockStream = new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('data: [DONE]\n\n'));
          controller.close();
        },
      });
      mockFetch.mockResolvedValueOnce({ ok: true, body: mockStream });

      await provider.streamChat(messages, [], {
        sessionId: 'paid-canary-session',
        messageId: 'paid-canary-message',
        maxOutputTokens: 128,
        onChunk: vi.fn(),
      });

      const requestInit = mockFetch.mock.calls[0]?.[1] as RequestInit | undefined;
      const body = JSON.parse(String(requestInit?.body)) as Record<string, unknown>;
      expect(body['max_tokens']).toBe(128);
    });

    it('REGRESSION: omits Authorization when the API key is empty', async () => {
      const messages: LLMMessage[] = [{ role: 'user', content: 'test' }];
      const tools: Array<{ name: string; description: string; parameters: Record<string, unknown> }> = [];
      const keylessProvider = new BaseOpenAICompatibleProvider('TestProvider', '', 'gpt-4', 'https://api.test.com');
      (keylessProvider as any).logger = mockLogger;

      const mockStream = new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('data: [DONE]\n\n'));
          controller.close();
        },
      });

      mockFetch.mockResolvedValueOnce({
        ok: true,
        body: mockStream,
      });

      await keylessProvider.streamChat(messages, tools, { sessionId: 'sess-123', messageId: 'msg-456', onChunk: vi.fn() });

      expect(mockFetch).toHaveBeenCalledWith(
        'https://api.test.com/chat/completions',
        expect.objectContaining({
          headers: expect.not.objectContaining({ Authorization: expect.any(String) }),
        }),
      );
    });

    it('REGRESSION: Xiaomi passes assistant reasoning_content back together with tool calls', async () => {
      const messages = [
        {
          role: 'assistant',
          content: '',
          toolCalls: [{ id: 'tc-1', name: 'my_tool', args: { prompt: 'cat' } }],
          reasoningContent: 'step 1',
        } as LLMMessage & { reasoningContent: string },
      ];
      const tools: Array<{ name: string; description: string; parameters: Record<string, unknown> }> = [];
      const xiaomiProvider = new XiaomiMiMoProvider('test-key', 'mimo-v2.5-pro', 'https://api.test.com');
      (xiaomiProvider as unknown as { logger: typeof mockLogger }).logger = mockLogger;

      const mockStream = new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('data: [DONE]\n\n'));
          controller.close();
        },
      });

      mockFetch.mockResolvedValueOnce({
        ok: true,
        body: mockStream,
      });

      await xiaomiProvider.streamChat(messages, tools, { sessionId: 'sess-123', messageId: 'msg-456', onChunk: vi.fn() });

      const request = mockFetch.mock.calls[0]?.[1] as { body: string };
      const parsed = JSON.parse(request.body) as { messages: Array<Record<string, unknown>> };

      expect(parsed.messages[0]).toEqual({
        role: 'assistant',
        content: null,
        reasoning_content: 'step 1',
        tool_calls: [
          {
            id: 'tc-1',
            type: 'function',
            function: { name: 'my_tool', arguments: '{"prompt":"cat"}' },
          },
        ],
      });
    });

    it('REGRESSION: Xiaomi can opt into MiFE cross-border access through a request header', async () => {
      process.env.XIAOMI_MIFE_ALLOW_CROSS_BORDER_ACCESS = 'true';
      const messages: LLMMessage[] = [{ role: 'user', content: 'test' }];
      const tools: Array<{ name: string; description: string; parameters: Record<string, unknown> }> = [];
      const xiaomiProvider = new XiaomiMiMoProvider('test-key', 'mimo-v2.5', 'https://api.test.com');
      (xiaomiProvider as unknown as { logger: typeof mockLogger }).logger = mockLogger;

      const createMockStream = () => new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('data: [DONE]\n\n'));
          controller.close();
        },
      });

      mockFetch.mockResolvedValueOnce({
        ok: true,
        body: createMockStream(),
      });

      try {
        await xiaomiProvider.streamChat(messages, tools, { sessionId: 'sess-123', messageId: 'msg-456', onChunk: vi.fn() });
      } finally {
        delete process.env.XIAOMI_MIFE_ALLOW_CROSS_BORDER_ACCESS;
      }

      expect(mockFetch).toHaveBeenCalledWith(
        'https://api.test.com/chat/completions',
        expect.objectContaining({
          headers: expect.objectContaining({
            'X-MiFE-Allow-Cross-Border-Access': 'true',
          }),
        }),
      );
    });

    it('REGRESSION: Xiaomi sends MiFE cross-border access by default and can disable it with false', async () => {
      const messages: LLMMessage[] = [{ role: 'user', content: 'test' }];
      const tools: Array<{ name: string; description: string; parameters: Record<string, unknown> }> = [];
      const xiaomiProvider = new XiaomiMiMoProvider('test-key', 'mimo-v2.5', 'https://api.test.com');
      (xiaomiProvider as unknown as { logger: typeof mockLogger }).logger = mockLogger;

      const createMockStream = () => new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('data: [DONE]\n\n'));
          controller.close();
        },
      });

      mockFetch.mockResolvedValueOnce({
        ok: true,
        body: createMockStream(),
      });

      await xiaomiProvider.streamChat(messages, tools, { sessionId: 'sess-123', messageId: 'msg-456', onChunk: vi.fn() });

      expect(mockFetch).toHaveBeenCalledWith(
        'https://api.test.com/chat/completions',
        expect.objectContaining({
          headers: expect.objectContaining({
            'X-MiFE-Allow-Cross-Border-Access': 'true',
          }),
        }),
      );

      mockFetch.mockReset();
      process.env.XIAOMI_MIFE_ALLOW_CROSS_BORDER_ACCESS = 'false';
      mockFetch.mockResolvedValueOnce({
        ok: true,
        body: createMockStream(),
      });

      try {
        await xiaomiProvider.streamChat(messages, tools, { sessionId: 'sess-123', messageId: 'msg-456', onChunk: vi.fn() });
      } finally {
        delete process.env.XIAOMI_MIFE_ALLOW_CROSS_BORDER_ACCESS;
      }

      expect(mockFetch).toHaveBeenCalledWith(
        'https://api.test.com/chat/completions',
        expect.objectContaining({
          headers: expect.not.objectContaining({
            'X-MiFE-Allow-Cross-Border-Access': expect.any(String),
          }),
        }),
      );
    });

    it('defaults Xiaomi requests to mimo-v2.5 when no model override is provided', async () => {
      const messages: LLMMessage[] = [{ role: 'user', content: 'test' }];
      const tools: Array<{ name: string; description: string; parameters: Record<string, unknown> }> = [];
      const xiaomiProvider = new XiaomiMiMoProvider('test-key', undefined, 'https://api.test.com');
      (xiaomiProvider as unknown as { logger: typeof mockLogger }).logger = mockLogger;

      mockFetch.mockResolvedValueOnce({
        ok: true,
        body: new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode('data: [DONE]\n\n'));
            controller.close();
          },
        }),
      });

      await xiaomiProvider.streamChat(messages, tools, { sessionId: 'sess-123', messageId: 'msg-456', onChunk: vi.fn() });

      const request = mockFetch.mock.calls[0]?.[1] as { body: string };
      const parsed = JSON.parse(request.body) as { model: string };
      expect(parsed.model).toBe('mimo-v2.5');
    });
  });

  describe('streamChat - Tool Call ID Collision (REGRESSION TEST)', () => {
    it('should generate unique tool call IDs even for calls in same millisecond', async () => {
      // Arrange
      const messages: LLMMessage[] = [{ role: 'user', content: 'test' }];
      const tools = [
        { name: 'tool1', description: 'Tool 1', parameters: {} },
        { name: 'tool2', description: 'Tool 2', parameters: {} },
      ];
      const onChunk = vi.fn();
      const sessionId = 'sess-123';
      const messageId = 'msg-456';

      // Mock stream that returns two tool calls in the same chunk
      const mockStream = new ReadableStream({
        async start(controller) {
          const encoder = new TextEncoder();
          // Send two tool calls in the same message (simulating same millisecond)
          controller.enqueue(
            encoder.encode(
              'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"name":"tool1","arguments":"{}"}},{"index":1,"function":{"name":"tool2","arguments":"{}"}}]}}]}\n\n',
            ),
          );
          controller.enqueue(encoder.encode('data: [DONE]\n\n'));
          controller.close();
        },
      });

      mockFetch.mockResolvedValueOnce({
        ok: true,
        body: mockStream,
      });

      // Act
      const result = await provider.streamChat(messages, tools, { sessionId, messageId, onChunk });

      // Assert
      // BUG: Current implementation uses Date.now() for ID, which could collide for calls in same ms
      // Expected: All tool call IDs should be unique
      const ids = result.map((tc) => tc.id);
      const uniqueIds = new Set(ids);
      expect(uniqueIds.size).toBe(result.length);
      expect(result).toHaveLength(2);
    });

    it('should generate unique IDs for multiple chunks with same timestamp', async () => {
      // Arrange
      const messages: LLMMessage[] = [{ role: 'user', content: 'test' }];
      const tools = [{ name: 'test_tool', description: 'Test', parameters: {} }];
      const onChunk = vi.fn();
      const sessionId = 'sess-123';
      const messageId = 'msg-456';

      // Mock stream that sends tool calls in rapid succession
      const mockStream = new ReadableStream({
        async start(controller) {
          const encoder = new TextEncoder();
          // First tool call
          controller.enqueue(
            encoder.encode(
              'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"name":"test_tool","arguments":"{\\"a\\":1}"}}]}}]}\n\n',
            ),
          );
          // Second tool call (could be in same millisecond)
          controller.enqueue(
            encoder.encode(
              'data: {"choices":[{"delta":{"tool_calls":[{"index":1,"function":{"name":"test_tool","arguments":"{\\"b\\":2}"}}]}}]}\n\n',
            ),
          );
          controller.enqueue(encoder.encode('data: [DONE]\n\n'));
          controller.close();
        },
      });

      mockFetch.mockResolvedValueOnce({
        ok: true,
        body: mockStream,
      });

      // Act
      const result = await provider.streamChat(messages, tools, { sessionId, messageId, onChunk });

      // Assert
      const ids = result.map((tc) => tc.id);
      const uniqueIds = new Set(ids);
      expect(uniqueIds.size).toBe(result.length);
    });
  });

  describe('streamChat - Normal Operation', () => {
    it('retries transient provider failures before streaming succeeds', async () => {
      const messages: LLMMessage[] = [{ role: 'user', content: 'test' }];
      const tools: Array<{ name: string; description: string; parameters: Record<string, unknown> }> = [];
      const onChunk = vi.fn();
      const mockStream = new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('data: [DONE]\n\n'));
          controller.close();
        },
      });

      mockFetch
        .mockResolvedValueOnce({
          ok: false,
          status: 503,
          statusText: 'Service Unavailable',
          text: vi.fn().mockResolvedValue('busy'),
        })
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          body: mockStream,
        });

      await provider.streamChat(messages, tools, { sessionId: 'sess-123', messageId: 'msg-456', onChunk });

      expect(mockFetch).toHaveBeenCalledTimes(2);
    });

    it('does not retry authentication failures', async () => {
      const messages: LLMMessage[] = [{ role: 'user', content: 'test' }];
      const tools: Array<{ name: string; description: string; parameters: Record<string, unknown> }> = [];

      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 401,
        statusText: 'Unauthorized',
        text: vi.fn().mockResolvedValue('bad key'),
      });

      await expect(provider.streamChat(messages, tools, {
        sessionId: 'sess-123',
        messageId: 'msg-456',
        onChunk: vi.fn(),
      })).rejects.toMatchObject({ code: 'LLM_AUTH' });
      expect(mockFetch).toHaveBeenCalledTimes(1);
    });

    it('maps structured provider quota errors by API error code', async () => {
      const messages: LLMMessage[] = [{ role: 'user', content: 'test' }];
      const tools: Array<{ name: string; description: string; parameters: Record<string, unknown> }> = [];

      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 400,
        statusText: 'Bad Request',
        text: vi.fn().mockResolvedValue(JSON.stringify({
          error: {
            code: 'insufficient_quota',
            message: 'Billing hard limit reached.',
            type: 'insufficient_quota',
          },
        })),
      });

      await expect(provider.streamChat(messages, tools, {
        sessionId: 'sess-123',
        messageId: 'msg-456',
        onChunk: vi.fn(),
      })).rejects.toMatchObject({ code: 'LLM_QUOTA' });
    });

    it('does not classify plain text error bodies as quota failures', async () => {
      const messages: LLMMessage[] = [{ role: 'user', content: 'test' }];
      const tools: Array<{ name: string; description: string; parameters: Record<string, unknown> }> = [];

      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 400,
        statusText: 'Bad Request',
        text: vi.fn().mockResolvedValue('Request rejected while checking quota policy.'),
      });

      await expect(provider.streamChat(messages, tools, {
        sessionId: 'sess-123',
        messageId: 'msg-456',
        onChunk: vi.fn(),
      })).rejects.toMatchObject({ code: 'LLM_ERROR' });
    });

    it('rejects malformed streamed tool arguments instead of executing empty args', async () => {
      const messages: LLMMessage[] = [{ role: 'user', content: 'test' }];
      const tools = [{ name: 'vfs_write', description: 'Write a file', parameters: {} }];
      const mockStream = new ReadableStream({
        start(controller) {
          const encoder = new TextEncoder();
          controller.enqueue(
            encoder.encode(
              'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"name":"vfs_write","arguments":"{\\"path\\":"}}]}}]}\n\n',
            ),
          );
          controller.enqueue(encoder.encode('data: [DONE]\n\n'));
          controller.close();
        },
      });

      mockFetch.mockResolvedValueOnce({
        ok: true,
        body: mockStream,
      });

      await expect(provider.streamChat(messages, tools, {
        sessionId: 'sess-123',
        messageId: 'msg-456',
        onChunk: vi.fn(),
      })).rejects.toMatchObject({ code: 'LLM_BAD_TOOL_ARGS' });
    });

    it('REGRESSION: emits tool intent when function name streams before arguments', async () => {
      const messages: LLMMessage[] = [{ role: 'user', content: 'build a calculator' }];
      const tools = [{ name: 'raapp_create', description: 'Create an app', parameters: {} }];
      const onChunk = vi.fn();
      const onToolArgChunk = vi.fn();
      const sessionId = 'sess-123';
      const messageId = 'msg-456';

      const mockStream = new ReadableStream({
        async start(controller) {
          const encoder = new TextEncoder();
          controller.enqueue(
            encoder.encode(
              'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"name":"raapp_create"}}]}}]}\n\n',
            ),
          );
          controller.enqueue(
            encoder.encode(
              'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"{\\"title\\":\\"Calculator\\"}"}}]}}]}\n\n',
            ),
          );
          controller.enqueue(encoder.encode('data: [DONE]\n\n'));
          controller.close();
        },
      });

      mockFetch.mockResolvedValueOnce({
        ok: true,
        body: mockStream,
      });

      await provider.streamChat(messages, tools, { sessionId, messageId, onChunk, onToolArgChunk });

      expect(onToolArgChunk).toHaveBeenCalledWith('raapp_create', 0);
    });

    it('should release the reader lock when abort happens mid-stream', async () => {
      const messages: LLMMessage[] = [{ role: 'user', content: 'test' }];
      const tools: Array<{ name: string; description: string; parameters: Record<string, unknown> }> = [];
      const sessionId = 'sess-123';
      const messageId = 'msg-456';
      const abortController = new AbortController();
      const reader = {
        read: vi.fn().mockResolvedValueOnce({
          done: false,
          value: new TextEncoder().encode('data: {"choices":[{"delta":{"content":"Hello"}}]}\n\n'),
        }),
        releaseLock: vi.fn(),
      };
      const onChunk = vi.fn((chunk: LLMStreamChunk) => {
        if (chunk.delta === 'Hello') {
          abortController.abort();
        }
      });

      mockFetch.mockResolvedValueOnce({
        ok: true,
        body: { getReader: () => reader },
      });

      const result = await provider.streamChat(messages, tools, { sessionId, messageId, onChunk, abortSignal: abortController.signal });

      expect(result).toEqual([]);
      expect(reader.releaseLock).toHaveBeenCalledOnce();
    });

    it('should stream content chunks correctly', async () => {
      // Arrange
      const messages: LLMMessage[] = [{ role: 'user', content: 'test' }];
      const tools: Array<{ name: string; description: string; parameters: Record<string, unknown> }> = [];
      const onChunk = vi.fn();
      const sessionId = 'sess-123';
      const messageId = 'msg-456';

      const mockStream = new ReadableStream({
        async start(controller) {
          const encoder = new TextEncoder();
          controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"Hello"}}]}\n\n'));
          controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":" World"}}]}\n\n'));
          controller.enqueue(encoder.encode('data: [DONE]\n\n'));
          controller.close();
        },
      });

      mockFetch.mockResolvedValueOnce({
        ok: true,
        body: mockStream,
      });

      // Act
      await provider.streamChat(messages, tools, { sessionId, messageId, onChunk });

      // Assert
      expect(onChunk).toHaveBeenCalledWith({
        delta: 'Hello',
        done: false,
        sessionId,
        messageId,
      });
      expect(onChunk).toHaveBeenCalledWith({
        delta: ' World',
        done: false,
        sessionId,
        messageId,
      });
      expect(onChunk).toHaveBeenCalledWith({
        delta: '',
        done: true,
        sessionId,
        messageId,
      });
    });
  });
});
