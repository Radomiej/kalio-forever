import { Injectable, Logger, Optional } from '@nestjs/common';
import { createSdkMcpServer, query, tool, type AnyZodRawShape, type SdkMcpToolDefinition } from '@anthropic-ai/claude-agent-sdk';
import { nanoid } from 'nanoid';
import { z } from 'zod';
import type { ToolMeta, ToolResult } from '@kalio/types';
import type { ILLMSource, LLMSourceParams } from '../chat/interfaces/llm-source.interface';
import type { InternalLLMChunk } from '../chat/interfaces/llm-chunk.types';
import type { ContextManagedLLMMessage } from '../../common/utils/context-managed-llm-message.util';
import { resolveClaudeAgentSdkExecutable } from './claude-agent-sdk-executable';
import { latestPromptImages } from './latest-prompt-images';
import { ClaudeAuthService } from '../credentials/claude-auth.service';
import { buildClaudeSubscriptionEnvironment } from '../credentials/claude-auth-env';

type ZodSchema = z.ZodType<unknown>;
type ZodShape = Record<string, ZodSchema>;

// Claude's native child/CLI execution tools are intentionally not part of the
// native Claude runtime. They remain a separate integration surface in Kalio.
const BLOCKED_NATIVE_CHILD_TOOL_NAMES = new Set([
  'run_cli_agent',
  'spawn_cli_agent',
  'message_cli_agent',
  'get_cli_agent_status',
  'stop_cli_agent',
  'run_subagent',
  'spawn_subagent',
  'message_subagent',
  'run_sub_agentflow',
]);

const CLAUDE_NATIVE_TOOL_NAMES = [
  'Read', 'Edit', 'Write', 'Glob', 'Grep', 'Bash', 'WebFetch', 'WebSearch',
  'NotebookEdit', 'TodoWrite', 'AskUserQuestion', 'EnterPlanMode', 'ExitPlanMode',
] as const;

@Injectable()
export class ClaudeAgentSdkLLMSource implements ILLMSource {
  private readonly logger = new Logger(ClaudeAgentSdkLLMSource.name);

  constructor(@Optional() private readonly claudeAuth?: ClaudeAuthService) {}

  private claudeEnvironment(): Promise<Record<string, string | undefined>> {
    return this.claudeAuth
      ? this.claudeAuth.resolveEnvironment('agent-sdk')
      : Promise.resolve(buildClaudeSubscriptionEnvironment(process.env));
  }

  async *stream(params: LLMSourceParams): AsyncGenerator<InternalLLMChunk> {
    if (params.toolsDisabled) throw new Error('LLM_TOOLS_DISABLED_UNSUPPORTED');
    const profile = params.executionProfile;
    if (!profile || profile.kind !== 'claude-agent-sdk') {
      throw new Error('Claude Agent SDK source requires a claude-agent-sdk execution profile.');
    }
    if (latestPromptImages(params.messages).length > 0) {
      throw new Error('The current Claude runtime integration accepts text only. Choose another runtime or remove the image.');
    }

    const queue: InternalLLMChunk[] = [];
    const waiters: Array<() => void> = [];
    const controller = new AbortController();
    const bridge = new ToolResultBridge();
    let finished = false;
    let streamError: Error | undefined;
    let partialTextSeen = false;
    let partialThinkingSeen = false;
    let textEmitted = false;
    let boundSessionId: string | undefined;
    const limits = claudeSdkIdleLimits();
    let idleTimer: ReturnType<typeof setTimeout> | undefined;
    let nativeToolInFlight = false;
    let pendingApprovals = 0;

    const enqueue = (chunk: InternalLLMChunk): void => {
      queue.push(chunk);
      waiters.shift()?.();
    };
    const finish = (error?: Error): void => {
      if (finished) return;
      if (idleTimer) clearTimeout(idleTimer);
      streamError = error;
      finished = true;
      waiters.splice(0).forEach((wake) => wake());
    };
    // Kalio-owned waits (tool execution incl. its HITL, native approvals) pause the watchdog:
    // a human may legitimately take long, and those waits are visible and stoppable elsewhere.
    const armIdle = (): void => {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = undefined;
      if (finished || bridge.pendingCount > 0 || pendingApprovals > 0) return;
      const ms = nativeToolInFlight ? limits.toolMs : limits.idleMs;
      if (ms <= 0) return;
      idleTimer = setTimeout(() => {
        finish(new ClaudeAgentSdkIdleTimeoutError(ms, nativeToolInFlight));
        controller.abort('CLAUDE_SDK_IDLE_TIMEOUT');
        bridge.failAll('Claude Agent SDK turn timed out.');
      }, ms);
      idleTimer.unref?.();
    };
    bridge.onIdleChange = armIdle;
    const abortHandler = (): void => {
      controller.abort(params.abortSignal?.reason);
      bridge.failAll('Claude Agent SDK turn was aborted.');
      finish();
    };

    if (params.abortSignal?.aborted) abortHandler();
    else params.abortSignal?.addEventListener('abort', abortHandler, { once: true });

    params.toolResultChannel?.setHandler((callId, result) => bridge.resolve(callId, result));

    const kalioToolMetas = params.tools.filter(isClaudeKalioTool);
    const providerToolNames = normalizeProviderToolNames(params.providerToolNames);
    const sdkTools = kalioToolMetas.map((meta) => buildSdkTool(meta, bridge, enqueue, controller.signal));
    // Kalio tools run through Kalio's dispatcher, which owns confirmation (HITL, policy, sub-agent
    // auto-approval and session-tree replay). A second SDK-level prompt duplicated that gate, bypassed
    // the sub-agent policy and left architecture branches waiting on an approval no UI surfaced.
    const autoAllowedToolNames = new Set(kalioToolMetas.map((meta) => `mcp__kalio__${meta.name}`));
    const mcpServer = createSdkMcpServer({
      name: 'kalio',
      version: '1',
      instructions: 'Kalio tools are already scoped to the current session. Never ask the model for session identifiers.',
      tools: sdkTools,
      alwaysLoad: true,
    });

    const maxTurns = claudeSdkMaxTurns();
    const consume = async (): Promise<void> => {
      try {
        const claudeExecutable = await resolveClaudeAgentSdkExecutable();
        const stream = query({
          prompt: buildPrompt(params.messages, params.externalThreadId),
          options: {
            abortController: controller,
            cwd: params.cwd,
            model: profile.model || params.model,
            effort: normalizeEffort(profile.reasoningEffort),
            maxTurns,
            settingSources: [],
            strictMcpConfig: true,
            systemPrompt: buildSystemPrompt(params.messages, providerToolNames),
            tools: providerToolNames,
            mcpServers: { kalio: mcpServer },
            env: await this.claudeEnvironment(),
            ...(claudeExecutable ? { pathToClaudeCodeExecutable: claudeExecutable } : {}),
            ...(params.externalThreadId ? { resume: params.externalThreadId } : {}),
            ...(params.structuredOutput
              ? { outputFormat: { type: 'json_schema' as const, schema: params.structuredOutput.schema } }
              : {}),
            canUseTool: async (toolName, input, options) => {
              if (autoAllowedToolNames.has(toolName)) {
                return { behavior: 'allow' as const, toolUseID: options.toolUseID };
              }
              pendingApprovals += 1;
              armIdle();
              let decision: Awaited<ReturnType<NonNullable<typeof params.onNativeApprovalRequested>>> | undefined;
              try {
                decision = await params.onNativeApprovalRequested?.({
                  method: 'claude.native_approval',
                  params: { toolName, input, toolUseId: options.toolUseID, title: options.title },
                });
              } finally {
                pendingApprovals -= 1;
                armIdle();
              }
              return decision === 'accept'
                ? { behavior: 'allow' as const, toolUseID: options.toolUseID }
                : { behavior: 'deny' as const, message: `Kalio rejected Claude tool ${toolName}.`, toolUseID: options.toolUseID };
            },
            includePartialMessages: true,
          },
        });

        armIdle();
        for await (const message of stream) {
          if (controller.signal.aborted) break;
          if (message.type === 'assistant') {
            nativeToolInFlight = message.message.content.some((block) => isRecord(block)
              && block['type'] === 'tool_use' && typeof block['name'] === 'string' && !block['name'].startsWith('mcp__kalio__'));
          } else if (message.type === 'user' || message.type === 'result') {
            nativeToolInFlight = false;
          }
          armIdle();
          if (message.type === 'system' && message.subtype === 'init') {
            boundSessionId = message.session_id;
            await params.onExternalThreadBound?.(message.session_id, {
              processEpoch: `${message.claude_code_version}:${message.session_id}`,
            });
            await params.onExternalAudit?.({
              eventName: 'claude.session.started',
              status: 'started',
              data: {
                sessionId: message.session_id,
                version: message.claude_code_version,
                model: message.model,
                toolNames: sdkTools.map((sdkTool) => sdkTool.name),
                providerToolNames,
              },
            });
            continue;
          }
          if (message.type === 'stream_event') {
            const delta = message.event;
            if (!isRecord(delta) || delta['type'] !== 'content_block_delta' || !isRecord(delta['delta'])) continue;
            const blockDelta = delta['delta'];
            if (blockDelta['type'] === 'text_delta' && typeof blockDelta['text'] === 'string') {
              partialTextSeen = true;
              enqueue({ type: 'text_delta', delta: blockDelta['text'] });
            } else if (blockDelta['type'] === 'thinking_delta' && typeof blockDelta['thinking'] === 'string') {
              partialThinkingSeen = true;
              enqueue({ type: 'thinking_delta', delta: blockDelta['thinking'] });
            }
            continue;
          }
          if (message.type === 'assistant') {
            // Full assistant messages repeat what partial deltas already streamed; emit only unseen kinds.
            for (const block of message.message.content) {
              if (!partialTextSeen && isRecord(block) && block['type'] === 'text' && typeof block['text'] === 'string') {
                textEmitted = true;
                enqueue({ type: 'text_delta', delta: block['text'] });
              } else if (!partialThinkingSeen && isRecord(block) && block['type'] === 'thinking' && typeof block['thinking'] === 'string') {
                enqueue({ type: 'thinking_delta', delta: block['thinking'] });
              }
            }
            continue;
          }
          if (message.type === 'result') {
            if (message.subtype === 'success') {
              if (!partialTextSeen && !textEmitted && message.result.trim()) enqueue({ type: 'text_delta', delta: message.result });
              if (params.structuredOutput) {
                const value = message.structured_output ?? parseJsonValue(message.result);
                if (value === undefined) {
                  finish(structuredOutputError('Claude Agent SDK finished without the requested structured output.'));
                  continue;
                }
                enqueue({ type: 'structured_output', value });
              }
              enqueue({ type: 'done' });
              finish();
            } else if (message.subtype === 'error_max_turns') {
              finish(new Error(`Claude used all ${maxTurns} agentic turns without finishing; raise CLAUDE_SDK_MAX_TURNS or split the task.`));
            } else if (message.subtype === 'error_max_structured_output_retries') {
              finish(structuredOutputError('Claude Agent SDK could not produce output matching the requested schema.'));
            } else {
              finish(new Error(message.errors.join('; ') || `Claude Agent SDK ended with ${message.subtype}.`));
            }
          }
        }
        if (!finished && !controller.signal.aborted) finish(new Error('Claude Agent SDK ended without a result.'));
      } catch (error) {
        if (!controller.signal.aborted) {
          const normalized = error instanceof Error ? error : new Error(String(error));
          this.logger.warn(`Claude Agent SDK stream failed: ${normalized.message}`);
          finish(normalized);
        }
      }
    };

    void consume();
    try {
      while (!finished || queue.length > 0) {
        while (queue.length > 0) yield queue.shift()!;
        if (finished) break;
        await new Promise<void>((resolve) => waiters.push(resolve));
      }
      if (streamError) throw streamError;
    } finally {
      if (idleTimer) clearTimeout(idleTimer);
      bridge.onIdleChange = undefined;
      params.abortSignal?.removeEventListener('abort', abortHandler);
      bridge.failAll('Claude Agent SDK turn ended before the tool result was returned.');
      if (boundSessionId) {
        await params.onExternalAudit?.({ eventName: 'claude.session.completed', status: 'completed', data: { sessionId: boundSessionId } });
      }
    }
  }
}

const DEFAULT_IDLE_MS = 5 * 60_000;
const DEFAULT_TOOL_IDLE_MS = 30 * 60_000;

export function claudeSdkIdleLimits(env: NodeJS.ProcessEnv = process.env): { idleMs: number; toolMs: number } {
  const read = (name: string, fallback: number): number => {
    const value = Number(env[name]);
    return env[name] !== undefined && Number.isFinite(value) && value >= 0 ? Math.floor(value) : fallback;
  };
  return { idleMs: read('CLAUDE_SDK_IDLE_TIMEOUT_MS', DEFAULT_IDLE_MS), toolMs: read('CLAUDE_SDK_TOOL_IDLE_TIMEOUT_MS', DEFAULT_TOOL_IDLE_MS) };
}

const DEFAULT_MAX_TURNS = 60;

/** Agentic turns (model ↔ tool round trips) allowed in one Kalio turn; implementers routinely need more than a handful. */
export function claudeSdkMaxTurns(env: NodeJS.ProcessEnv = process.env): number {
  const value = Number(env['CLAUDE_SDK_MAX_TURNS']);
  return Number.isInteger(value) && value > 0 ? value : DEFAULT_MAX_TURNS;
}

export class ClaudeAgentSdkIdleTimeoutError extends Error {
  readonly code = 'LLM_TIMEOUT';
  constructor(readonly idleMs: number, readonly toolInProgress: boolean) {
    super(`CLAUDE_SDK_IDLE_TIMEOUT: Claude sent no update for ${Math.round(idleMs / 1000)}s`
      + `${toolInProgress ? ' while a native tool was in progress' : ''}; the turn was cancelled. Send a follow-up message to retry.`);
  }
}

class ToolResultBridge {
  private readonly pending = new Map<string, { resolve: (result: ToolResult) => void }>();
  onIdleChange?: () => void;

  get pendingCount(): number { return this.pending.size; }

  wait(callId: string, abortSignal: AbortSignal): Promise<ToolResult> {
    if (abortSignal.aborted) return Promise.resolve(abortedToolResult(callId));
    return new Promise((resolve) => {
      this.pending.set(callId, { resolve });
      this.onIdleChange?.();
      abortSignal.addEventListener('abort', () => {
        this.resolve(callId, abortedToolResult(callId));
      }, { once: true });
    });
  }

  resolve(callId: string, result: ToolResult): void {
    const pending = this.pending.get(callId);
    if (!pending) return;
    this.pending.delete(callId);
    pending.resolve(result);
    this.onIdleChange?.();
  }

  failAll(message: string): void {
    for (const [callId, pending] of this.pending) {
      this.pending.delete(callId);
      pending.resolve({ callId, status: 'error', errorCode: 'CLAUDE_TURN_ENDED', errorMessage: message });
    }
  }
}

function buildSdkTool(
  meta: ToolMeta,
  bridge: ToolResultBridge,
  enqueue: (chunk: InternalLLMChunk) => void,
  abortSignal: AbortSignal,
): SdkMcpToolDefinition<AnyZodRawShape> {
  const inputSchema = toZodShape(meta.parameters);
  const sdkTool = tool(meta.name, meta.description, inputSchema, async (args) => {
    const callId = nanoid();
    const normalizedArgs = isRecord(args) ? args : {};
    enqueue({ type: 'tool_call', callId, name: meta.name, args: normalizedArgs });
    return toMcpResult(await bridge.wait(callId, abortSignal));
  });
  return sdkTool as unknown as SdkMcpToolDefinition<AnyZodRawShape>;
}

function toMcpResult(result: ToolResult): { content: [{ type: 'text'; text: string }]; isError?: boolean } {
  if (result.status === 'success') {
    return { content: [{ type: 'text', text: JSON.stringify(result.data ?? null) }] };
  }
  return {
    content: [{ type: 'text', text: result.errorMessage ?? result.errorCode ?? 'Kalio tool failed.' }],
    isError: true,
  };
}

function abortedToolResult(callId: string): ToolResult {
  return { callId, status: 'cancelled', errorMessage: 'Claude Agent SDK turn was aborted.' };
}

function isClaudeKalioTool(meta: ToolMeta): boolean {
  return !meta.serverKey?.trim()
    && !BLOCKED_NATIVE_CHILD_TOOL_NAMES.has(meta.name);
}

function buildPrompt(messages: ContextManagedLLMMessage[], resumed: string | undefined): string {
  if (resumed) return latestUserMessage(messages) || 'Continue the current task.';
  const transcript = messages
    .filter((message) => message.role !== 'system')
    .map((message) => `${message.role.toUpperCase()}:\n${contentText(message.content)}`)
    .filter((message) => message.trim().length > 0)
    .join('\n\n');
  return transcript || 'Continue the current task.';
}

function buildSystemPrompt(messages: ContextManagedLLMMessage[], providerToolNames: string[]): string {
  const system = messages.find((message) => message.role === 'system');
  const nativeToolsPolicy = providerToolNames.length === 0
    ? 'Claude built-in tools and external MCP access are disabled; filesystem and shell operations, when available, must go through Kalio tools and policy.'
    : `Claude built-in tools are limited to the explicitly enabled list: ${providerToolNames.join(', ')}. External MCP access remains disabled; Kalio tools and policy still govern the Kalio surface.`;
  return [
    system ? contentText(system.content) : '',
    'You are running as a local Claude Agent SDK runtime hosted by Kalio.',
    nativeToolsPolicy,
  ].filter(Boolean).join('\n\n');
}

function normalizeEffort(value: string | undefined): 'low' | 'medium' | 'high' | 'xhigh' | 'max' | undefined {
  const effort = value?.trim().toLowerCase();
  return effort === 'low' || effort === 'medium' || effort === 'high' || effort === 'xhigh' || effort === 'max'
    ? effort
    : undefined;
}

function normalizeProviderToolNames(names: string[] | undefined): string[] {
  const allowed = new Set<string>(CLAUDE_NATIVE_TOOL_NAMES);
  return [...new Set((names ?? [])
    .map((name) => name.trim())
    .filter((name) => allowed.has(name)))];
}

function toZodShape(parameters: unknown): ZodShape {
  if (!isRecord(parameters) || !isRecord(parameters['properties'])) return {};
  const required = new Set(Array.isArray(parameters['required'])
    ? parameters['required'].filter((value): value is string => typeof value === 'string')
    : []);
  const shape: ZodShape = {};
  for (const [name, schema] of Object.entries(parameters['properties'])) {
    const value = toZodSchema(schema);
    shape[name] = required.has(name) ? value : value.optional();
  }
  return shape;
}

function toZodSchema(schema: unknown): ZodSchema {
  if (!isRecord(schema)) return z.unknown();
  if (Array.isArray(schema['enum'])) return z.string();
  switch (schema['type']) {
    case 'string': return z.string();
    case 'number':
    case 'integer': return z.number();
    case 'boolean': return z.boolean();
    case 'array': return z.array(toZodSchema(schema['items']));
    case 'object': return z.object(toZodShape(schema)).passthrough();
    case 'null': return z.null();
    default: return z.unknown();
  }
}

function latestUserMessage(messages: ContextManagedLLMMessage[]): string {
  const user = [...messages].reverse().find((message) => message.role === 'user');
  return user ? contentText(user.content) : '';
}

function contentText(content: ContextManagedLLMMessage['content']): string {
  if (typeof content === 'string') return content;
  return content.filter((part) => part.type === 'text').map((part) => part.text).join('\n');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function parseJsonValue(text: string): unknown {
  const trimmed = text.trim();
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return undefined;
  try {
    return JSON.parse(trimmed) as unknown;
  } catch {
    return undefined;
  }
}

function structuredOutputError(message: string): Error & { code: 'LLM_BAD_STRUCTURED_OUTPUT' } {
  return Object.assign(new Error(message), { code: 'LLM_BAD_STRUCTURED_OUTPUT' as const });
}
