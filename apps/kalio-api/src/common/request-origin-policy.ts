import { isIP } from 'node:net';
import { resolveCorsOrigins } from '../cors-origins';

/**
 * Kalio has no login, so the browser's Origin and Host headers are what keeps other websites out
 * (docs/spec/request-origin-policy.md). One rule for REST and Socket.IO.
 */
export interface OriginRequest {
  method?: string;
  headers: Record<string, string | string[] | undefined>;
}

export type OriginRefusal = 'HOST_NOT_ALLOWED' | 'ORIGIN_NOT_ALLOWED';

export const ORIGIN_REFUSAL_MESSAGES: Record<OriginRefusal, string> = {
  HOST_NOT_ALLOWED: 'Kalio does not know this address. If you open Kalio through your own domain, add it to CORS_ORIGIN and restart.',
  ORIGIN_NOT_ALLOWED: 'Another website tried to control Kalio, so the request was refused. If this is your own domain, add it to CORS_ORIGIN and restart.',
};

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

function configuredOrigins(env: NodeJS.ProcessEnv): (string | RegExp)[] {
  const decision = env['KALIO_DECISION_FRONTEND_ORIGINS'];
  return [...resolveCorsOrigins(env['CORS_ORIGIN']), ...(decision ? resolveCorsOrigins(decision) : [])];
}

function parseHost(host: string): URL | null {
  try {
    const url = new URL(`http://${host}`);
    return url.pathname === '/' && !url.username && !url.search && !url.hash ? url : null;
  } catch {
    return null;
  }
}

/** Names nobody outside can point at this computer through public DNS (blocks DNS rebinding). */
function isLocalName(hostname: string): boolean {
  const name = hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '');
  return isIP(name) !== 0 || !name.includes('.') || name.endsWith('.localhost') || name.endsWith('.internal');
}

export function isTrustedHost(host: string | undefined, env: NodeJS.ProcessEnv = process.env): boolean {
  const url = host ? parseHost(host) : null;
  if (!url) return false;
  // Only the name counts here: the UI and the API may use different ports of the same domain.
  return isLocalName(url.hostname) || configuredOrigins(env).some((origin) =>
    typeof origin === 'string' && URL.canParse(origin) && new URL(origin).hostname === url.hostname);
}

export function isTrustedOrigin(origin: string, host: string | undefined, env: NodeJS.ProcessEnv = process.env): boolean {
  // Compared as text: `new URL('tauri://localhost').origin` is "null".
  if (configuredOrigins(env).some((allowed) => (typeof allowed === 'string' ? allowed === origin : allowed.test(origin)))) return true;
  if (!/^https?:\/\//i.test(origin) || !URL.canParse(origin) || !isTrustedHost(host, env)) return false;
  return new URL(origin).host === parseHost(host!)?.host;
}

/** Null means the request may continue. `stateful` is for sockets: they can write, so reads get no exception. */
export function refuseForeignRequest(
  request: OriginRequest,
  options: { stateful?: boolean; env?: NodeJS.ProcessEnv } = {},
): OriginRefusal | null {
  const env = options.env ?? process.env;
  const host = request.headers['host'];
  if (typeof host !== 'string' || !isTrustedHost(host, env)) return 'HOST_NOT_ALLOWED';
  if (!options.stateful && SAFE_METHODS.has((request.method ?? 'GET').toUpperCase())) return null;
  const origin = request.headers['origin'];
  // Command-line tools and MCP clients send no Origin; browsers always do for writes and sockets.
  if (origin === undefined) return request.headers['sec-fetch-site'] === 'cross-site' ? 'ORIGIN_NOT_ALLOWED' : null;
  return typeof origin === 'string' && isTrustedOrigin(origin, host, env) ? null : 'ORIGIN_NOT_ALLOWED';
}
