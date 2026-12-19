import { createHash } from 'node:crypto';

/** Debug switch for prompt-cache diagnosis (T-77): logs hashes of request parts, never their contents. */
export const PREFIX_DEBUG_ENV = 'KALIO_LLM_PREFIX_DEBUG';

const short = (value: unknown): string => createHash('sha256').update(JSON.stringify(value) ?? '').digest('hex').slice(0, 8);

function label(item: Record<string, unknown>): string {
  if (typeof item.type === 'string') return item.type === 'function_call' || item.type === 'function_call_output' ? `${item.type}:${String(item.call_id ?? '')}` : item.type;
  return String(item.role ?? '?');
}

/**
 * One line per request: the tool list hash, each tool's hash, then each input item as `label=hash`.
 * Two consecutive lines show where a request stops being a prefix of the previous one.
 */
export function responsesRequestFingerprint(body: string): string {
  const parsed = JSON.parse(body) as { tools?: Array<Record<string, unknown>>; input?: Array<Record<string, unknown>> };
  const tools = parsed.tools ?? [];
  const toolPart = `tools=${short(tools)}[${tools.map((tool) => `${String(tool.name)}:${short(tool)}`).join(',')}]`;
  const inputPart = (parsed.input ?? []).map((item, index) => `${index}:${label(item)}=${short(item)}`).join(' ');
  return `${toolPart} input=${inputPart}`;
}
