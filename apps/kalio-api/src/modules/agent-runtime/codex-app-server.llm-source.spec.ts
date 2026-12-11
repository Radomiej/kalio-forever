import { describe, expect, it, vi } from 'vitest';
import type { ExecutionProfile, ToolResult } from '@kalio/types';
import type { LLMSourceParams, LLMToolResultChannel } from '../chat/interfaces/llm-source.interface';
import type {
  CodexAppServerConnection,
  CodexServerNotification,
  CodexServerRequest,
} from './codex-app-server.host';
import { CodexAppServerLLMSource } from './codex-app-server.llm-source';
import { codexStructuredOutputCases, completedItem, completedTurn, finalMessageItem } from './codex-app-server.structured-output.fixtures';

it('rejects toolsDisabled on generator advance before opening any Codex host', async () => {
  const host = { get: vi.fn(), ensure: vi.fn(), onConnectionLost: vi.fn() };
  const source = new CodexAppServerLLMSource(host as never);
  const stream = source.stream({ toolsDisabled: true, messages: [], tools: [], sessionId: 'review', messageId: 'answer' });
  expect(host.get).not.toHaveBeenCalled();
  await expect(stream.next()).rejects.toThrow('LLM_TOOLS_DISABLED_UNSUPPORTED');
  expect(host.get).not.toHaveBeenCalled(); expect(host.ensure).not.toHaveBeenCalled();
  expect(host.onConnectionLost).not.toHaveBeenCalled();
});

// Lifecycle fixtures use a verified catalog; real admission is covered separately.
vi.mock('./codex-model-catalog', () => ({
  readCodexModels: vi.fn().mockResolvedValue(['gpt-5.4', 'gpt-5.6-luna']),
}));

class FakeConnection implements CodexAppServerConnection {
  constructor(private readonly turnNotifications?: CodexServerNotification[]) {}
  readonly processEpoch = 'epoch-1';
  readonly requests: Array<{ method: string; params: unknown }> = [];
  readonly responses: Array<{ id: string | number; result: unknown }> = [];
  private readonly requestListeners = new Set<(request: CodexServerRequest) => void | Promise<void>>();
  private readonly notificationListeners = new Set<(notification: CodexServerNotification) => void>();

  async request(method: string, params: unknown): Promise<unknown> {
    this.requests.push({ method, params });
    if (method === 'thread/start' || method === 'thread/resume') return {
      thread: { id: 'thread-1' }, activePermissionProfile: { id: (params as Record<string, unknown>)['permissions'] },
    };
    if (method === 'turn/start') {
      if (this.turnNotifications) {
        queueMicrotask(() => this.turnNotifications?.forEach(event => this.emitNotification(event)));
        return { turn: { id: 'turn-1', status: 'inProgress', error: null } };
      }
      queueMicrotask(() => this.emitNotification({
        method: 'item/agentMessage/delta',
        params: { threadId: 'thread-1', turnId: 'turn-1', itemId: 'item-1', delta: 'hello' },
      }));
      queueMicrotask(() => this.emitNotification({
        method: 'turn/completed',
        params: { threadId: 'thread-1', turn: { id: 'turn-1', status: 'completed', error: null } },
      }));
      return { turn: { id: 'turn-1', status: 'inProgress', error: null } };
    }
    throw new Error(`Unexpected request ${method}`);
  }

  notify(_method: string, _params?: unknown): void {}

  respond(id: string | number, result: unknown): void {
    this.responses.push({ id, result });
  }

  onRequest(listener: (request: CodexServerRequest) => void | Promise<void>): () => void {
    this.requestListeners.add(listener);
    return () => this.requestListeners.delete(listener);
  }

  onNotification(listener: (notification: CodexServerNotification) => void): () => void {
    this.notificationListeners.add(listener);
    return () => this.notificationListeners.delete(listener);
  }

  async close(): Promise<void> {}

  notifyRequest(request: CodexServerRequest): void {
    for (const listener of this.requestListeners) void listener(request);
  }

  emitNotification(notification: CodexServerNotification): void {
    for (const listener of this.notificationListeners) listener(notification);
  }
}

function profile(overrides: Partial<ExecutionProfile> = {}): ExecutionProfile {
  return {
    id: 'codex-guard',
    name: 'Codex Guard',
    kind: 'codex-app-server',
    model: 'gpt-5.4',
    approvalMode: 'codex_guard',
    enabled: true,
    capabilitiesVersion: '1',
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

function params(connection: FakeConnection, overrides: Partial<LLMSourceParams> = {}): LLMSourceParams {
  return {
    messages: [
      { role: 'system', content: 'You are Kalio.' },
      { role: 'user', content: 'Say hello.' },
    ],
    tools: [],
    sessionId: 'session-1',
    messageId: 'message-1',
    executionProfile: profile(),
    toolResultChannel: { setHandler: vi.fn() },
    ...overrides,
  };
}

describe('CodexAppServerLLMSource', () => {
  const structuredRequest = codexStructuredOutputCases[0]!.request;

  async function collect(connection: FakeConnection, overrides: Partial<LLMSourceParams> = {}) {
    const source = new CodexAppServerLLMSource({ getConnection: vi.fn().mockResolvedValue(connection) } as never);
    const chunks = [];
    for await (const chunk of source.stream(params(connection, overrides))) chunks.push(chunk);
    return chunks;
  }

  it('does not request or emit structured output for ordinary turns', async () => {
    const connection = new FakeConnection([completedItem(finalMessageItem), completedTurn()]);
    expect(await collect(connection)).toEqual([{ type: 'done' }]);
    expect(connection.requests.find(({ method }) => method === 'turn/start')?.params).not.toHaveProperty('outputSchema');
  });

  it('ignores commentary and unrelated turn/thread messages when collecting native output', async () => {
    const connection = new FakeConnection([
      { method: 'item/agentMessage/delta', params: { threadId: 'thread-1', turnId: 'turn-1', delta: '{"partial":' } },
      completedItem({ ...finalMessageItem, phase: 'commentary' }),
      { ...completedItem(finalMessageItem), params: { threadId: 'other', turnId: 'turn-1', item: finalMessageItem } },
      completedTurn(),
    ]);
    const chunks = await collect(connection, { structuredOutput: structuredRequest });
    expect(chunks).toEqual([{ type: 'text_delta', delta: '{"partial":' }, { type: 'done' }]);
  });

  it('maps a complete legacy phase-null agent item without parsing its deltas', async () => {
    const connection = new FakeConnection([completedItem({ ...finalMessageItem, phase: null }), completedTurn()]);
    expect(await collect(connection, { structuredOutput: structuredRequest })).toEqual([
      { type: 'structured_output', value: codexStructuredOutputCases[0]!.value }, { type: 'done' },
    ]);
  });

  it('rejects malformed schema-bound final JSON', async () => {
    const connection = new FakeConnection([completedItem({ ...finalMessageItem, text: '{"partial":' }), completedTurn()]);
    await expect(collect(connection, { structuredOutput: structuredRequest })).rejects.toThrow('CODEX_STRUCTURED_OUTPUT_INVALID');
  });

  it.each(['failed', 'interrupted'])('never promotes a %s turn to structured output', async status => {
    const event = completedTurn([finalMessageItem]);
    event.params = { threadId: 'thread-1', turn: { id: 'turn-1', status, error: { message: 'Turn failed' }, items: [finalMessageItem] } };
    const connection = new FakeConnection([completedItem(finalMessageItem), event]);
    await expect(collect(connection, { structuredOutput: structuredRequest })).rejects.toThrow('Turn failed');
  });

  it('keeps JSON text fallback for older servers without final item notifications', async () => {
    const text = JSON.stringify(codexStructuredOutputCases[0]!.value);
    const connection = new FakeConnection([
      { method: 'item/agentMessage/delta', params: { threadId: 'thread-1', turnId: 'turn-1', delta: text } },
      completedTurn(),
    ]);
    const original = connection.request.bind(connection);
    vi.spyOn(connection, 'request').mockImplementation(async (method, input) => {
      if (method === 'turn/start' && (input as Record<string, unknown>)['outputSchema']) {
        connection.requests.push({ method, params: input });
        throw new Error('unknown field `outputSchema`, expected one of `threadId`, `input`');
      }
      return original(method, input);
    });
    expect(await collect(connection, { structuredOutput: structuredRequest })).toEqual([
      { type: 'text_delta', delta: text }, { type: 'done' },
    ]);
    const turns = connection.requests.filter(({ method }) => method === 'turn/start');
    expect(turns).toHaveLength(2);
    expect(turns[0]?.params).toHaveProperty('outputSchema', structuredRequest.schema);
    const { outputSchema: _schema, ...legacy } = turns[0]!.params as Record<string, unknown>;
    expect(turns[1]?.params).toEqual(legacy);
  });

  it('keeps text fallback when an older server silently ignores outputSchema', async () => {
    const text = JSON.stringify(codexStructuredOutputCases[0]!.value);
    const connection = new FakeConnection([
      { method: 'item/agentMessage/delta', params: { threadId: 'thread-1', turnId: 'turn-1', delta: text } }, completedTurn(),
    ]);
    expect(await collect(connection, { structuredOutput: structuredRequest })).toEqual([
      { type: 'text_delta', delta: text }, { type: 'done' },
    ]);
  });

  it('does not retry a rejected outputSchema after Stop', async () => {
    const connection = new FakeConnection();
    const controller = new AbortController();
    const original = connection.request.bind(connection);
    vi.spyOn(connection, 'request').mockImplementation(async (method, input) => {
      if (method !== 'turn/start') return original(method, input);
      connection.requests.push({ method, params: input });
      controller.abort();
      throw new Error('unknown field `outputSchema`');
    });
    await expect(collect(connection, { structuredOutput: structuredRequest, abortSignal: controller.signal })).rejects.toThrow('outputSchema');
    expect(connection.requests.filter(({ method }) => method === 'turn/start')).toHaveLength(1);
  });

  it.each(['Invalid schema for outputSchema: required must include every property', 'network disconnected', 'Invalid params'])(
    'does not silently downgrade native output on %s', async message => {
      const connection = new FakeConnection();
      const original = connection.request.bind(connection);
      vi.spyOn(connection, 'request').mockImplementation(async (method, input) => {
        if (method !== 'turn/start') return original(method, input);
        connection.requests.push({ method, params: input });
        throw new Error(message);
      });
      await expect(collect(connection, { structuredOutput: structuredRequest })).rejects.toThrow(message);
      expect(connection.requests.filter(({ method }) => method === 'turn/start')).toHaveLength(1);
    },
  );

  it.each(codexStructuredOutputCases)('transports native $name output using the 0.167 protocol', async ({ request, value, notifications }) => {
    const connection = new FakeConnection();
    const original = connection.request.bind(connection);
    vi.spyOn(connection, 'request').mockImplementation(async (method, input) => {
      if (method !== 'turn/start') return original(method, input);
      connection.requests.push({ method, params: input });
      queueMicrotask(() => notifications.forEach(event => connection.emitNotification(event)));
      return { turn: { id: 'turn-1', status: 'inProgress', error: null } };
    });
    const source = new CodexAppServerLLMSource({ getConnection: vi.fn().mockResolvedValue(connection) } as never);
    const chunks = [];
    for await (const chunk of source.stream(params(connection, { structuredOutput: request }))) chunks.push(chunk);
    expect(connection.requests.find(({ method }) => method === 'turn/start')?.params).toMatchObject({ outputSchema: request.schema });
    expect(chunks.filter(chunk => chunk.type === 'structured_output')).toEqual([{ type: 'structured_output', value }]);
    expect(chunks.at(-1)).toEqual({ type: 'done' });
  });

  it.each(['codex_guard', 'kalio_strict'] as const)('restricts native reads and Kalio review for %s, including resumed threads', async (approvalMode) => {
    const connection = new FakeConnection();
    const source = new CodexAppServerLLMSource({ getConnection: vi.fn().mockResolvedValue(connection) } as never);
    for await (const _chunk of source.stream(params(connection, {
      cwd: 'C:\\Projects\\kalio', externalThreadId: 'thread-1', executionProfile: profile({ approvalMode }),
    }))) { /* consume fixture */ }
    const resumed = connection.requests.find(({ method }) => method === 'thread/resume')?.params as Record<string, unknown>;
    const permissions = resumed['permissions'];
    expect(permissions).toEqual(expect.stringMatching(/^kalio_native_/));
    expect(resumed).toMatchObject({
      approvalPolicy: 'untrusted', approvalsReviewer: 'user',
      config: { [`permissions.${String(permissions)}`]: {
        filesystem: { ':root': 'deny', ':minimal': 'read', 'C:\\Projects\\kalio': 'read' },
        network: { enabled: false },
      }, 'memories.use_memories': false, 'memories.generate_memories': false },
    });
    expect(resumed).not.toHaveProperty('sandbox');
    const turn = connection.requests.find(({ method }) => method === 'turn/start')?.params;
    expect(turn).toMatchObject({ permissions, approvalPolicy: 'untrusted', approvalsReviewer: 'user' });
    expect(turn).not.toHaveProperty('sandboxPolicy');
  });

  it('refuses to start a turn when the server ignores the restricted permission profile', async () => {
    const connection = new FakeConnection();
    const original = connection.request.bind(connection);
    vi.spyOn(connection, 'request').mockImplementation((method, input) => method === 'thread/start'
      ? Promise.resolve({ thread: { id: 'thread-1' } }) : original(method, input));
    const source = new CodexAppServerLLMSource({ getConnection: vi.fn().mockResolvedValue(connection) } as never);
    await expect(source.stream(params(connection)).next()).rejects.toThrow('CODEX_NATIVE_BOUNDARY_UNVERIFIED');
    expect(connection.requests.some(({ method }) => method === 'turn/start')).toBe(false);
  });

  it.each([
    { turnId: 'turn-1' },
    { threadId: 'thread-1' },
    { threadId: 'other', turnId: 'turn-1' },
  ])('declines native approval without valid session correlation: %j', async (correlation) => {
    const connection = new FakeConnection();
    const original = connection.request.bind(connection);
    vi.spyOn(connection, 'request').mockImplementation(async (method, input) => {
      if (method === 'turn/start') queueMicrotask(() => connection.notifyRequest({
        id: 23, method: 'item/commandExecution/requestApproval', params: { ...correlation, command: 'pnpm test' },
      }));
      return original(method, input);
    });
    const approval = vi.fn().mockResolvedValue('accept');
    const source = new CodexAppServerLLMSource({ getConnection: vi.fn().mockResolvedValue(connection) } as never);
    for await (const _chunk of source.stream(params(connection, { onNativeApprovalRequested: approval }))) { /* consume */ }
    expect(approval).not.toHaveBeenCalled();
    expect(connection.responses).toEqual([{ id: 23, result: { decision: 'decline' } }]);
  });

  it('starts a thread, streams agent deltas, and completes the turn', async () => {
    const connection = new FakeConnection();
    const host = { getConnection: vi.fn().mockResolvedValue(connection) };
    const source = new CodexAppServerLLMSource(host as never);
    const chunks = [];

    for await (const chunk of source.stream(params(connection))) chunks.push(chunk);

    expect(connection.requests.map((request) => request.method)).toEqual(['thread/start', 'turn/start']);
    expect(chunks).toEqual([{ type: 'text_delta', delta: 'hello' }, { type: 'done' }]);
  });

  it('sends the latest attachment with the text as an App Server image input', async () => {
    const connection = new FakeConnection();
    const source = new CodexAppServerLLMSource({ getConnection: vi.fn().mockResolvedValue(connection) } as never);
    const url = 'data:image/png;base64,aGVsbG8=';
    const messages: LLMSourceParams['messages'] = [
      { role: 'user', content: [{ type: 'image_url', image_url: { url: 'data:image/png;base64,b2xk' } }] },
      { role: 'user', content: [{ type: 'text', text: 'Describe this' }, { type: 'image_url', image_url: { url } }] },
    ];
    for await (const _chunk of source.stream(params(connection, { messages }))) { /* collect until completed */ }
    expect(connection.requests.find((request) => request.method === 'turn/start')?.params).toMatchObject({
      input: [{ type: 'text', text: 'Describe this', text_elements: [] }, { type: 'image', url }],
    });
  });

  it('keeps max for GPT-5.6 and downgrades it for older Codex models', async () => {
    const olderConnection = new FakeConnection();
    const olderSource = new CodexAppServerLLMSource({ getConnection: vi.fn().mockResolvedValue(olderConnection) } as never);
    for await (const _chunk of olderSource.stream(params(olderConnection, {
      executionProfile: profile({ model: 'gpt-5.4', reasoningEffort: 'max' }),
    }))) { /* consume */ }
    expect((olderConnection.requests.find((request) => request.method === 'turn/start')?.params as Record<string, unknown>)['effort'])
      .toBe('xhigh');

    const gpt56Connection = new FakeConnection();
    const gpt56Source = new CodexAppServerLLMSource({ getConnection: vi.fn().mockResolvedValue(gpt56Connection) } as never);
    for await (const _chunk of gpt56Source.stream(params(gpt56Connection, {
      executionProfile: profile({ model: 'gpt-5.6-luna', reasoningEffort: 'max' }),
    }))) { /* consume */ }
    expect((gpt56Connection.requests.find((request) => request.method === 'turn/start')?.params as Record<string, unknown>)['effort'])
      .toBe('max');
  });

  it('matches a real turn/completed notification after turn/start resolves', async () => {
    const connection = new FakeConnection();
    vi.spyOn(connection, 'request').mockImplementation(async (method, requestParams) => {
      connection.requests.push({ method, params: requestParams });
      if (method === 'thread/start') return { thread: { id: 'thread-1' }, activePermissionProfile: { id: (requestParams as Record<string, unknown>)['permissions'] } };
      if (method === 'turn/start') {
        await Promise.resolve();
        connection.emitNotification({
          method: 'item/agentMessage/delta',
          params: { threadId: 'thread-1', turnId: 'turn-1', itemId: 'item-1', delta: 'real' },
        });
        connection.emitNotification({
          method: 'turn/completed',
          params: { threadId: 'thread-1', turn: { id: 'turn-1', status: 'completed', error: null } },
        });
        return { turn: { id: 'turn-1', status: 'inProgress', error: null } };
      }
      throw new Error(`Unexpected request ${method}`);
    });
    const source = new CodexAppServerLLMSource({ getConnection: vi.fn().mockResolvedValue(connection) } as never);

    const chunks = [];
    for await (const chunk of source.stream(params(connection))) chunks.push(chunk);

    expect(chunks).toEqual([{ type: 'text_delta', delta: 'real' }, { type: 'done' }]);
  });

  it('forwards Codex thread token usage as provider-reported usage', async () => {
    const connection = new FakeConnection();
    vi.spyOn(connection, 'request').mockImplementation(async (method, requestParams) => {
      connection.requests.push({ method, params: requestParams });
      if (method === 'thread/start') return { thread: { id: 'thread-1' }, activePermissionProfile: { id: (requestParams as Record<string, unknown>)['permissions'] } };
      if (method === 'turn/start') {
        queueMicrotask(() => connection.emitNotification({
          method: 'thread/tokenUsage/updated',
          params: {
            threadId: 'thread-1',
            turnId: 'turn-1',
            tokenUsage: {
              last: { inputTokens: 120, outputTokens: 24, totalTokens: 144 },
              total: { inputTokens: 120, outputTokens: 24, totalTokens: 144 },
            },
          },
        }));
        queueMicrotask(() => connection.emitNotification({
          method: 'turn/completed',
          params: { threadId: 'thread-1', turn: { id: 'turn-1', status: 'completed', error: null } },
        }));
        return { turn: { id: 'turn-1', status: 'inProgress', error: null } };
      }
      throw new Error(`Unexpected request ${method}`);
    });
    const source = new CodexAppServerLLMSource({ getConnection: vi.fn().mockResolvedValue(connection) } as never);

    const chunks = [];
    for await (const chunk of source.stream(params(connection))) chunks.push(chunk);

    expect(chunks).toEqual([
      { type: 'usage', promptTokens: 120, completionTokens: 24, totalTokens: 144 },
      { type: 'done' },
    ]);
  });

  it('starts a fresh thread when a persisted Codex thread cannot be resumed', async () => {
    const connection = new FakeConnection();
    vi.spyOn(connection, 'request').mockImplementation(async (method, requestParams) => {
      connection.requests.push({ method, params: requestParams });
      if (method === 'thread/resume') throw new Error('thread not found after process restart');
      if (method === 'thread/start') return { thread: { id: 'thread-2' }, activePermissionProfile: { id: (requestParams as Record<string, unknown>)['permissions'] } };
      if (method === 'turn/start') {
        connection.emitNotification({
          method: 'item/agentMessage/delta',
          params: { threadId: 'thread-2', turnId: 'turn-2', itemId: 'item-2', delta: 'rebound' },
        });
        connection.emitNotification({
          method: 'turn/completed',
          params: { threadId: 'thread-2', turn: { id: 'turn-2', status: 'completed', error: null } },
        });
        return { turn: { id: 'turn-2', status: 'inProgress', error: null } };
      }
      throw new Error(`Unexpected request ${method}`);
    });
    const onExternalAudit = vi.fn();
    const source = new CodexAppServerLLMSource({ getConnection: vi.fn().mockResolvedValue(connection) } as never);

    const chunks = [];
    for await (const chunk of source.stream(params(connection, {
      externalThreadId: 'stale-thread',
      onExternalAudit,
    }))) chunks.push(chunk);

    expect(connection.requests.map((request) => request.method)).toEqual(['thread/resume', 'thread/start', 'turn/start']);
    expect(onExternalAudit).toHaveBeenCalledWith({
      eventName: 'codex.thread.rebound',
      status: 'started',
      data: { authProfileId: 'codex-guard', previousThreadId: 'stale-thread', reason: 'resume_failed' },
    });
    expect(chunks).toEqual([{ type: 'text_delta', delta: 'rebound' }, { type: 'done' }]);
  });

  it('routes dynamic tool calls through the runtime result channel before replying to Codex', async () => {
    const connection = new FakeConnection();
    const channelHandlers: Array<(callId: string, result: ToolResult) => Promise<void> | void> = [];
    const channel: LLMToolResultChannel = { setHandler: (handler) => channelHandlers.push(handler) };
    const originalRequest = connection.request.bind(connection);
    vi.spyOn(connection, 'request').mockImplementation(async (method, requestParams) => {
      if (method === 'turn/start') {
        connection.requests.push({ method, params: requestParams });
        queueMicrotask(() => connection.notifyRequest({
          id: 9,
          method: 'item/tool/call',
          params: { threadId: 'thread-1', turnId: 'turn-1', callId: 'call-1', tool: 'vfs_list', arguments: { path: '.' } },
        }));
        return { turn: { id: 'turn-1', status: 'inProgress', error: null } };
      }
      const response = await originalRequest(method, requestParams);
      return response;
    });
    const source = new CodexAppServerLLMSource({ getConnection: vi.fn().mockResolvedValue(connection) } as never);
    const iterator = source.stream(params(connection, {
      cwd: 'C:\\Projects\\kalio',
      tools: [{ name: 'vfs_list', description: 'list', parameters: {}, requiresConfirmation: false }],
      toolResultChannel: channel,
    }))[Symbol.asyncIterator]();

    await expect(iterator.next()).resolves.toEqual({ done: false, value: { type: 'tool_call', callId: 'call-1', name: 'vfs_list', args: { path: '.' } } });
    expect(channelHandlers).toHaveLength(1);
    await channelHandlers[0]!('call-1', { callId: 'call-1', status: 'success', data: { entries: [] } });
    connection.emitNotification({
      method: 'item/agentMessage/delta',
      params: { threadId: 'thread-1', turnId: 'turn-1', itemId: 'item-1', delta: 'done' },
    });
    connection.emitNotification({
      method: 'turn/completed',
      params: { threadId: 'thread-1', turn: { id: 'turn-1', status: 'completed', error: null } },
    });
    await iterator.return?.(undefined);
    const threadStart = connection.requests.find((request) => request.method === 'thread/start');
    expect(threadStart?.params).toMatchObject({
      cwd: 'C:\\Projects\\kalio',
      runtimeWorkspaceRoots: ['C:\\Projects\\kalio'],
      dynamicTools: [{ type: 'function', name: 'vfs_list', description: 'list', inputSchema: {} }],
    });
    expect(connection.responses).toEqual([{
      id: 9,
      result: { contentItems: [{ type: 'inputText', text: JSON.stringify({ entries: [] }) }], success: true },
    }]);
  });

  it.each(['codex_guard', 'kalio_strict'] as const)('routes %s native approvals through the Kalio callback and returns the protocol decision', async (approvalMode) => {
    const connection = new FakeConnection();
    vi.spyOn(connection, 'request').mockImplementation(async (method, requestParams) => {
      connection.requests.push({ method, params: requestParams });
      if (method === 'thread/start') return { thread: { id: 'thread-1' }, activePermissionProfile: { id: (requestParams as Record<string, unknown>)['permissions'] } };
      if (method === 'turn/start') {
        queueMicrotask(() => connection.notifyRequest({
          id: 17,
          method: 'item/commandExecution/requestApproval',
          params: { threadId: 'thread-1', turnId: 'turn-1', itemId: 'item-1', command: 'pnpm test' },
        }));
        queueMicrotask(() => connection.emitNotification({
          method: 'turn/completed',
          params: { threadId: 'thread-1', turn: { id: 'turn-1', status: 'completed', error: null } },
        }));
        return { turn: { id: 'turn-1', status: 'inProgress', error: null } };
      }
      throw new Error(`Unexpected request ${method}`);
    });
    const approval = vi.fn().mockResolvedValue('accept' as const);
    const source = new CodexAppServerLLMSource({ getConnection: vi.fn().mockResolvedValue(connection) } as never);

    const chunks = [];
    for await (const chunk of source.stream(params(connection, {
      executionProfile: profile({ approvalMode }),
      onNativeApprovalRequested: approval,
    }))) chunks.push(chunk);

    expect(approval).toHaveBeenCalledWith({
      method: 'item/commandExecution/requestApproval',
      params: { threadId: 'thread-1', turnId: 'turn-1', itemId: 'item-1', command: 'pnpm test' },
    });
    expect(connection.responses).toEqual([{ id: 17, result: { decision: 'accept' } }]);
    expect(chunks).toEqual([{ type: 'done' }]);
  });

});
