import { describe, expect, it, vi } from 'vitest';
import type { ExecutionProfile, ToolMeta, ToolResult } from '@kalio/types';
import { ClaudeAgentSdkLLMSource, claudeSdkMaxTurns } from './claude-agent-sdk.llm-source';

const sdk = vi.hoisted(() => ({
  query: vi.fn(),
  createSdkMcpServer: vi.fn((options: unknown) => options),
  tool: vi.fn((name: string, description: string, inputSchema: unknown, handler: unknown) => ({ name, description, inputSchema, handler })),
}));

vi.mock('@anthropic-ai/claude-agent-sdk', () => sdk);

const profile: ExecutionProfile = {
  id: 'claude-local',
  name: 'Claude local',
  kind: 'claude-agent-sdk',
  model: 'claude-sonnet-4-6',
  approvalMode: 'kalio_strict',
  enabled: true,
  capabilitiesVersion: '1',
  createdAt: 1,
  updatedAt: 1,
};

const toolMeta: ToolMeta = {
  name: 'vfs_read',
  description: 'Read a file from the current VFS workspace.',
  parameters: {
    type: 'object',
    properties: { path: { type: 'string' } },
    required: ['path'],
  },
  requiresConfirmation: false,
};

function messages() {
  return [
    { role: 'system' as const, content: 'Follow Kalio policy.' },
    { role: 'user' as const, content: 'Read the README.' },
  ];
}

describe('ClaudeAgentSdkLLMSource', () => {
  it('rejects toolsDisabled on generator advance before SDK or bridge creation', async () => {
    const counts = [sdk.query.mock.calls.length, sdk.tool.mock.calls.length, sdk.createSdkMcpServer.mock.calls.length];
    await expect(new ClaudeAgentSdkLLMSource().stream({ toolsDisabled: true, messages: [], tools: [],
      sessionId: 'review', messageId: 'answer', executionProfile: profile }).next()).rejects.toThrow('LLM_TOOLS_DISABLED_UNSUPPORTED');
    expect([sdk.query.mock.calls.length, sdk.tool.mock.calls.length, sdk.createSdkMcpServer.mock.calls.length]).toEqual(counts);
  });
  it('maps SDK streaming messages and binds the external session without loading user settings', async () => {
    sdk.query.mockReturnValue((async function* () {
      yield { type: 'system', subtype: 'init', session_id: 'claude-session-1', claude_code_version: '2.1.220', model: 'claude-sonnet-4-6' };
      yield { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Hello from Claude.' } } };
      yield { type: 'result', subtype: 'success', result: 'Hello from Claude.', errors: [] };
    })());
    const bound = vi.fn(async () => undefined);
    const chunks = await collect(new ClaudeAgentSdkLLMSource().stream({
      messages: messages() as never,
      tools: [],
      sessionId: 'kalio-session',
      messageId: 'message-1',
      executionProfile: profile,
      onExternalThreadBound: bound,
    }));

    expect(chunks).toEqual([
      { type: 'text_delta', delta: 'Hello from Claude.' },
      { type: 'done' },
    ]);
    expect(sdk.query).toHaveBeenCalledWith(expect.objectContaining({
      prompt: 'USER:\nRead the README.',
      options: expect.objectContaining({
        settingSources: [],
        tools: [],
        strictMcpConfig: true,
        systemPrompt: expect.stringContaining('Claude built-in tools and external MCP access are disabled'),
      }),
    }));
    expect(bound).toHaveBeenCalledWith('claude-session-1', { processEpoch: '2.1.220:claude-session-1' });
  });

  it('passes the environment resolved by ClaudeAuthService to the SDK and surfaces a missing-key error', async () => {
    sdk.query.mockReset();
    sdk.query.mockReturnValue((async function* () {
      yield { type: 'result', subtype: 'success', result: 'ok', errors: [] };
    })());
    const env = { ANTHROPIC_API_KEY: 'sk-saved', ANTHROPIC_BASE_URL: 'https://api.anthropic.com' };
    const resolveEnvironment = vi.fn(async () => env);
    await collect(new ClaudeAgentSdkLLMSource({ resolveEnvironment } as never).stream({
      messages: messages() as never, tools: [], sessionId: 's', messageId: 'm', executionProfile: profile,
    }));
    expect(resolveEnvironment).toHaveBeenCalledWith('agent-sdk');
    expect((sdk.query.mock.calls[0]?.[0] as { options: { env: unknown } }).options.env).toBe(env);

    sdk.query.mockClear();
    const failing = new ClaudeAgentSdkLLMSource({ resolveEnvironment: vi.fn(async () => { throw new Error('no Anthropic credential is saved'); }) } as never);
    await expect(collect(failing.stream({
      messages: messages() as never, tools: [], sessionId: 's', messageId: 'm', executionProfile: profile,
    }))).rejects.toThrow('no Anthropic credential is saved');
    expect(sdk.query).not.toHaveBeenCalled();
  });

  it('routes an in-process Kalio tool call through the existing result channel', async () => {
    let resultHandler: ((callId: string, result: ToolResult) => void) | undefined;
    sdk.query.mockReturnValue((async function* () {
      yield { type: 'system', subtype: 'init', session_id: 'claude-session-2', claude_code_version: '2.1.220', model: 'claude-sonnet-4-6' };
      const definition = sdk.tool.mock.results[0]?.value as { handler: (args: Record<string, unknown>, extra: unknown) => Promise<unknown> };
      const toolResult = await definition.handler({ path: 'README.md' }, {});
      expect(toolResult).toEqual(expect.objectContaining({ content: [expect.objectContaining({ type: 'text' })] }));
      yield { type: 'result', subtype: 'success', result: 'Done.', errors: [] };
    })());

    const iterator = new ClaudeAgentSdkLLMSource().stream({
      messages: messages() as never,
      tools: [toolMeta],
      sessionId: 'kalio-session',
      messageId: 'message-2',
      executionProfile: profile,
      toolResultChannel: { setHandler: (handler) => { resultHandler = handler; } },
    })[Symbol.asyncIterator]();

    const toolCall = await iterator.next();
    expect(toolCall.value).toMatchObject({ type: 'tool_call', name: 'vfs_read', args: { path: 'README.md' } });
    const callId = (toolCall.value as { callId: string }).callId;
    resultHandler?.(callId, { callId, status: 'success', data: { content: 'read' } });

    const remaining = await collectIterator(iterator);
    expect(remaining).toContainEqual({ type: 'done' });
    expect(sdk.createSdkMcpServer).toHaveBeenCalledWith(expect.objectContaining({ name: 'kalio', alwaysLoad: true }));
  });

  it('keeps external/child tools out while opting into a persona-owned Claude tool list', async () => {
    sdk.query.mockClear();
    sdk.tool.mockClear();
    sdk.createSdkMcpServer.mockClear();
    sdk.query.mockReturnValue((async function* () {
      yield { type: 'system', subtype: 'init', session_id: 'claude-session-3', claude_code_version: '2.1.240', model: 'claude-sonnet-5' };
      yield { type: 'result', subtype: 'success', result: 'Scoped.', errors: [] };
    })());

    const externalMcpTool: ToolMeta = {
      name: 'external_search',
      description: 'External MCP search.',
      parameters: { type: 'object', properties: {} },
      requiresConfirmation: false,
      serverKey: 'external-search',
    };
    const childTool: ToolMeta = {
      name: 'run_cli_agent',
      description: 'Run a separate CLI child.',
      parameters: { type: 'object', properties: {} },
      requiresConfirmation: true,
      domain: 'cli_agent',
    };
    const confirmationTool: ToolMeta = {
      name: 'vfs_write',
      description: 'Write a file in the current VFS workspace.',
      parameters: { type: 'object', properties: {} },
      requiresConfirmation: true,
    };
    const configuredWebTool: ToolMeta = {
      name: 'web_search',
      description: 'Search the web through Kalio.',
      parameters: { type: 'object', properties: {} },
      requiresConfirmation: false,
    };

    const approval = vi.fn(async () => 'accept' as const);
    await collect(new ClaudeAgentSdkLLMSource().stream({
      messages: messages() as never,
      tools: [toolMeta, externalMcpTool, childTool, confirmationTool, configuredWebTool],
      sessionId: 'kalio-session',
      messageId: 'message-3',
      executionProfile: { ...profile, model: 'claude-sonnet-5' },
      providerToolNames: ['Read', 'WebSearch', 'Task', 'mcp__external'],
      onNativeApprovalRequested: approval,
    }));

    const serverOptions = sdk.createSdkMcpServer.mock.calls[0]?.[0] as { tools: Array<{ name: string }> };
    expect(serverOptions.tools.map((tool) => tool.name)).toEqual(['vfs_read', 'vfs_write', 'web_search']);
    expect(sdk.query).toHaveBeenCalledWith(expect.objectContaining({
      options: expect.objectContaining({
        tools: ['Read', 'WebSearch'],
      }),
    }));
    const queryOptions = (sdk.query.mock.calls[0]?.[0] as { options: Record<string, unknown> }).options;
    expect(queryOptions).not.toHaveProperty('allowedTools');
    expect(queryOptions['canUseTool']).toEqual(expect.any(Function));
    const canUseTool = queryOptions['canUseTool'] as (
      toolName: string,
      input: unknown,
      options: { toolUseID: string; title?: string },
    ) => Promise<{ behavior: string; toolUseID: string; message?: string }>;
    await expect(canUseTool('mcp__kalio__vfs_read', {}, { toolUseID: 'safe-1' })).resolves.toEqual({
      behavior: 'allow',
      toolUseID: 'safe-1',
    });
    await expect(canUseTool('mcp__kalio__vfs_write', { path: 'README.md' }, { toolUseID: 'write-1', title: 'Write file' })).resolves.toEqual({
      behavior: 'allow',
      toolUseID: 'write-1',
    });
    await expect(canUseTool('Read', { file_path: 'README.md' }, { toolUseID: 'read-1', title: 'Read file' })).resolves.toEqual({
      behavior: 'allow',
      toolUseID: 'read-1',
    });
    // Kalio's dispatcher owns confirmation for its own tools; the SDK must not add a second gate.
    expect(approval).not.toHaveBeenCalledWith(expect.objectContaining({
      params: expect.objectContaining({ toolName: 'mcp__kalio__vfs_write' }),
    }));
    expect(approval).toHaveBeenCalledTimes(1);
    expect(approval).toHaveBeenCalledWith(expect.objectContaining({
      method: 'claude.native_approval',
      params: expect.objectContaining({ toolName: 'Read', toolUseId: 'read-1' }),
    }));
  });
});

describe('ClaudeAgentSdkLLMSource reliability', () => {
  const base = { messages: messages() as never, sessionId: 'kalio-session', messageId: 'm', executionProfile: profile };

  it('does not repeat streamed thinking when the full assistant message arrives', async () => {
    sdk.query.mockReturnValue((async function* () {
      yield { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: 'plan' } } };
      yield { type: 'assistant', message: { content: [{ type: 'thinking', thinking: 'plan' }, { type: 'text', text: 'Hi.' }] } };
      yield { type: 'result', subtype: 'success', result: 'Hi.', errors: [] };
    })());
    const chunks = await collect(new ClaudeAgentSdkLLMSource().stream({ ...base, tools: [] }));
    expect(chunks).toEqual([
      { type: 'thinking_delta', delta: 'plan' },
      { type: 'text_delta', delta: 'Hi.' },
      { type: 'done' },
    ]);
  });

  const routerSchema = { name: 'architecture_router_output', schema: { type: 'object', properties: { nextAction: { type: 'string' } } } };

  it('requests SDK structured output and emits it so router slots can route (ACCEPT must not fall back)', async () => {
    const decision = { nextAction: 'route_to', targetNodeId: 'final-artifact' };
    sdk.query.mockReturnValue((async function* () {
      yield { type: 'result', subtype: 'success', result: 'ACCEPT', structured_output: decision, errors: [] };
    })());
    const chunks = await collect(new ClaudeAgentSdkLLMSource().stream({ ...base, tools: [], structuredOutput: routerSchema }));
    expect(sdk.query).toHaveBeenLastCalledWith(expect.objectContaining({
      options: expect.objectContaining({ outputFormat: { type: 'json_schema', schema: routerSchema.schema } }),
    }));
    expect(chunks).toEqual([
      { type: 'text_delta', delta: 'ACCEPT' },
      { type: 'structured_output', value: decision },
      { type: 'done' },
    ]);
  });

  it('fails with a repairable structured-output error instead of silently dropping the route', async () => {
    sdk.query.mockReturnValue((async function* () {
      yield { type: 'result', subtype: 'success', result: 'Goal Master Judgment: ACCEPT', errors: [] };
    })());
    await expect(collect(new ClaudeAgentSdkLLMSource().stream({ ...base, tools: [], structuredOutput: routerSchema })))
      .rejects.toMatchObject({ code: 'LLM_BAD_STRUCTURED_OUTPUT' });
    sdk.query.mockReturnValue((async function* () {
      yield { type: 'result', subtype: 'error_max_structured_output_retries', errors: [] };
    })());
    await expect(collect(new ClaudeAgentSdkLLMSource().stream({ ...base, tools: [], structuredOutput: routerSchema })))
      .rejects.toMatchObject({ code: 'LLM_BAD_STRUCTURED_OUTPUT' });
  });

  it('allows implementer-sized tool loops (not 8 turns) and names the limit when it is hit', async () => {
    expect(claudeSdkMaxTurns({})).toBe(60);
    expect(claudeSdkMaxTurns({ CLAUDE_SDK_MAX_TURNS: '12' })).toBe(12);
    expect(claudeSdkMaxTurns({ CLAUDE_SDK_MAX_TURNS: 'x' })).toBe(60);
    sdk.query.mockReturnValue((async function* () {
      yield { type: 'result', subtype: 'error_max_turns', errors: [] };
    })());
    await expect(collect(new ClaudeAgentSdkLLMSource().stream({ ...base, tools: [] })))
      .rejects.toThrow('CLAUDE_SDK_MAX_TURNS');
    expect(sdk.query).toHaveBeenLastCalledWith(expect.objectContaining({ options: expect.objectContaining({ maxTurns: 60 }) }));
  });

  it('fails a silent turn with LLM_TIMEOUT instead of hanging', async () => {
    vi.stubEnv('CLAUDE_SDK_IDLE_TIMEOUT_MS', '30');
    try {
      sdk.query.mockImplementation(({ options }: { options: { abortController: AbortController } }) => (async function* () {
        yield { type: 'system', subtype: 'init', session_id: 's', claude_code_version: '2', model: 'm' };
        await new Promise((resolve) => options.abortController.signal.addEventListener('abort', resolve, { once: true }));
      })());
      await expect(collect(new ClaudeAgentSdkLLMSource().stream({ ...base, tools: [] })))
        .rejects.toMatchObject({ code: 'LLM_TIMEOUT', message: expect.stringContaining('CLAUDE_SDK_IDLE_TIMEOUT') });
    } finally {
      vi.unstubAllEnvs();
      sdk.query.mockReset();
    }
  });

  it('pauses the watchdog while a Kalio tool (and its approval) is pending', async () => {
    vi.stubEnv('CLAUDE_SDK_IDLE_TIMEOUT_MS', '30');
    try {
      let resultHandler: ((callId: string, result: ToolResult) => void) | undefined;
      sdk.tool.mockClear();
      sdk.query.mockImplementation(() => (async function* () {
        yield { type: 'system', subtype: 'init', session_id: 's', claude_code_version: '2', model: 'm' };
        const definition = sdk.tool.mock.results[0]?.value as { handler: (args: Record<string, unknown>) => Promise<unknown> };
        await definition.handler({ path: 'README.md' });
        yield { type: 'result', subtype: 'success', result: 'Done.', errors: [] };
      })());
      const iterator = new ClaudeAgentSdkLLMSource().stream({
        ...base, tools: [toolMeta], toolResultChannel: { setHandler: (handler) => { resultHandler = handler; } },
      })[Symbol.asyncIterator]();
      const call = await iterator.next();
      await new Promise((resolve) => setTimeout(resolve, 120));
      const callId = (call.value as { callId: string }).callId;
      resultHandler?.(callId, { callId, status: 'success', data: {} });
      expect(await collectIterator(iterator)).toContainEqual({ type: 'done' });
    } finally {
      vi.unstubAllEnvs();
      sdk.query.mockReset();
    }
  });
});

async function collect(iterable: AsyncIterable<unknown>): Promise<unknown[]> {
  const values: unknown[] = [];
  for await (const value of iterable) values.push(value);
  return values;
}

async function collectIterator(iterator: AsyncIterator<unknown>): Promise<unknown[]> {
  const values: unknown[] = [];
  while (true) {
    const next = await iterator.next();
    if (next.done) return values;
    values.push(next.value);
  }
}
