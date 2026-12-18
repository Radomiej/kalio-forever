import type { LLMToolCall } from '@kalio/types';

/**
 * T-59: every blender_render call carries its whole script and its result the whole facts.json, and both were
 * resent on each later call. Only the newest render stays whole; older ones point at the files already in the
 * VFS (models/<name>.py, renders/<name>/facts.json). Rows, order and tool-call pairing are unchanged.
 * T-65: applied to persisted rows before tool-result sanitizing, and idempotent, so an elided row is byte-identical
 * in every later request and stays inside the provider's prompt-cache prefix. Spec: docs/spec/blender-render-tool.md.
 */
const TOOL = 'blender_render';
const NOTE = 'Superseded by a newer render; read the files above if you need the full script or facts.';

interface HistoryRow { role: string; content: unknown; toolCalls?: LLMToolCall[]; toolCallId?: string }

export function elideSupersededBlenderRenders<T extends HistoryRow>(messages: T[]): T[] {
  const callIds = messages.flatMap((message) => message.toolCalls ?? []).filter((call) => call.name === TOOL).map((call) => call.id);
  if (callIds.length < 2) return messages;
  const superseded = new Set(callIds.slice(0, -1));
  return messages.map((message) => {
    if (message.role === 'assistant' && message.toolCalls?.some((call) => superseded.has(call.id))) {
      return { ...message, toolCalls: message.toolCalls.map((call) => (superseded.has(call.id) ? elideCall(call) : call)) };
    }
    const isToolRow = message.role === 'tool' || message.role === 'tool_result';
    if (isToolRow && message.toolCallId && superseded.has(message.toolCallId) && typeof message.content === 'string') {
      return { ...message, content: elideResult(message.content) };
    }
    return message;
  });
}

function elideCall(call: LLMToolCall): LLMToolCall {
  const name = typeof call.args['name'] === 'string' ? call.args['name'] : 'unknown';
  if (typeof call.args['code'] !== 'string') return call;
  return { ...call, args: { ...call.args, code: `[script elided: superseded by a newer render; saved at models/${name}.py]` } };
}

function elideResult(content: string): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    return content; // Plain-text results (timeouts, errors) are short and kept as evidence.
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return content;
  const result = parsed as Record<string, unknown>;
  if (result['note'] === NOTE) return content; // already elided
  const facts = result['facts'] && typeof result['facts'] === 'object' ? result['facts'] as Record<string, unknown> : null;
  return JSON.stringify({
    ok: result['ok'], name: result['name'], script: result['script'], views: result['views'], glb: result['glb'], error: result['error'],
    facts: facts ? {
      mesh_objects: facts['mesh_objects'], total_triangles: facts['total_triangles'],
      overall_size_xyz: facts['overall_size_xyz'], file: `${String(result['outDir'])}/facts.json`,
    } : null,
    note: NOTE,
  });
}
