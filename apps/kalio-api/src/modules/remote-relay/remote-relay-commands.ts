import type { RemoteSessionCommandRejection, RemoteSessionCreateInput, RemoteSessionMessageInput } from '@kalio/types';

export const MAX_PROMPT_BYTES = 8 * 1024;
export const MAX_TITLE_CHARS = 80;
export const CREATE_LIMIT_PER_MINUTE = 6;
export const MESSAGE_LIMIT_PER_MINUTE = 20;
export const OPTIONS_LIMIT_PER_MINUTE = 30;
export const MAX_CONCURRENT_CREATES = 2;
const WINDOW_MS = 60_000;
const DEVICE_ID = /^[a-zA-Z0-9_-]{1,128}$/;
const OPTION_ID = /^[a-zA-Z0-9_:.-]{1,128}$/;
const SESSION_ID = /^[a-zA-Z0-9_-]{1,128}$/;

type Parsed<T> = { ok: true; value: T } | { ok: false; reason: RemoteSessionCommandRejection };
export function isDeviceId(value: unknown): value is string {
  return typeof value === 'string' && DEVICE_ID.test(value);
}
function text(value: unknown): Parsed<string> {
  if (typeof value !== 'string') return { ok: false, reason: 'invalid_prompt' };
  const trimmed = value.trim();
  if (!trimmed || trimmed.includes('\0')) return { ok: false, reason: 'invalid_prompt' };
  if (Buffer.byteLength(trimmed, 'utf8') > MAX_PROMPT_BYTES) return { ok: false, reason: 'prompt_too_long' };
  return { ok: true, value: trimmed };
}

/** Defence in depth: the relay validates the same limits, but the host never trusts its input. */
export function parseCreate(payload: Record<string, unknown>, deviceId: string): Parsed<RemoteSessionCreateInput> {
  const prompt = text(payload['prompt']);
  if (!prompt.ok) return prompt;
  const mode = payload['mode'] ?? 'chat';
  if (mode !== 'chat' && mode !== 'workflow') return { ok: false, reason: 'invalid_mode' };
  const input: RemoteSessionCreateInput = { mode, prompt: prompt.value, deviceId };
  const rawTitle = payload['title'];
  if (rawTitle !== undefined && rawTitle !== null) {
    if (typeof rawTitle !== 'string' || [...rawTitle.trim()].length > MAX_TITLE_CHARS || /\p{Cc}/u.test(rawTitle)) {
      return { ok: false, reason: 'invalid_title' };
    }
    if (rawTitle.trim()) input.title = rawTitle.trim();
  }
  for (const key of ['personaId', 'workflowId', 'projectId', 'executionProfileId'] as const) {
    const value = payload[key];
    if (value === undefined || value === null) continue;
    if (typeof value !== 'string' || !OPTION_ID.test(value)) return { ok: false, reason: 'invalid_option' };
    input[key] = value;
  }
  return { ok: true, value: input };
}

export function parseMessage(payload: Record<string, unknown>, deviceId: string): Parsed<RemoteSessionMessageInput> {
  const sessionId = payload['sessionId'];
  if (typeof sessionId !== 'string' || !SESSION_ID.test(sessionId)) return { ok: false, reason: 'invalid_session' };
  const content = text(payload['content']);
  return content.ok ? { ok: true, value: { sessionId, content: content.value, deviceId } } : content;
}

/** Sliding window per device and command. */
export class DeviceRateLimiter {
  private readonly hits = new Map<string, number[]>();
  allow(deviceId: string, command: string, limit: number, now = Date.now()): boolean {
    const key = `${deviceId}\0${command}`;
    const recent = (this.hits.get(key) ?? []).filter((at) => now - at < WINDOW_MS);
    if (recent.length >= limit) { this.hits.set(key, recent); return false; }
    recent.push(now);
    this.hits.set(key, recent);
    return true;
  }
  /** Drop idle keys so a long-lived host does not retain every device it ever saw. */
  prune(now = Date.now()): void {
    for (const [key, hits] of this.hits) if (hits.every((at) => now - at >= WINDOW_MS)) this.hits.delete(key);
  }
}
