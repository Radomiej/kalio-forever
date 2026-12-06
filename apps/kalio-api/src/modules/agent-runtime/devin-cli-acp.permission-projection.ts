import type { RequestPermissionRequest } from '@agentclientprotocol/sdk';

/** Approval context only: never copy arbitrary provider inputs, bodies or output. */
export function projectDevinPermissionDetails(toolCall: RequestPermissionRequest['toolCall']): Record<string, unknown> {
  const clean = (value: unknown, limit: number): string | undefined => {
    if (typeof value !== 'string') return undefined;
    const text = value.replace(/\p{Cc}/gu, '').trim();
    return text ? text.slice(0, limit) : undefined;
  };
  const locations = toolCall.locations?.slice(0, 10).flatMap(location => {
    const path = clean(location.path, 2048);
    return path ? [{ path }] : [];
  });
  const input = typeof toolCall.rawInput === 'object' && toolCall.rawInput !== null && !Array.isArray(toolCall.rawInput)
    ? toolCall.rawInput as Record<string, unknown> : undefined;
  const path = clean(input?.path, 2048);
  const command = clean(input?.command, 4096);
  return {
    ...(locations?.length ? { locations } : {}),
    ...(path || command ? { rawInput: { ...(path ? { path } : {}), ...(command ? { command } : {}) } } : {}),
  };
}
