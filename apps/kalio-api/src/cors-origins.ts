function withLoopbackAliases(origin: string): string[] {
  try {
    const url = new URL(origin);
    if (url.hostname === 'localhost') {
      const alias = new URL(origin);
      alias.hostname = '127.0.0.1';
      return [origin, alias.toString().replace(/\/$/, '')];
    }
    if (url.hostname === '127.0.0.1') {
      const alias = new URL(origin);
      alias.hostname = 'localhost';
      return [origin, alias.toString().replace(/\/$/, '')];
    }
  } catch {
    return [origin];
  }

  return [origin];
}

/** Any port on this computer. Used only when no origin is configured (plain `node dist/main.js`, tests). */
const LOOPBACK_ORIGIN = /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i;

/**
 * Origins that may call the API from another address. `*` is not honoured: Kalio has no login, so a wildcard
 * would let every website the user visits read their data (docs/spec/request-origin-policy.md).
 */
export function resolveCorsOrigins(configuredOrigins: string | undefined): (string | RegExp)[] {
  const rawOrigins = (configuredOrigins ?? '')
    .split(',')
    .map((value) => value.trim())
    .filter((value) => value.length > 0 && value !== '*');

  if (rawOrigins.length === 0) {
    return [LOOPBACK_ORIGIN];
  }

  const normalized = new Set<string>();
  for (const origin of rawOrigins) {
    for (const alias of withLoopbackAliases(origin)) {
      normalized.add(alias.replace(/\/$/, ''));
    }
  }

  return [...normalized];
}

/** Shape main.ts expects; never returns `*`. */
export function normalizeCorsOrigins(configuredOrigins: string | undefined): '*' | (string | RegExp)[] {
  return resolveCorsOrigins(configuredOrigins);
}
