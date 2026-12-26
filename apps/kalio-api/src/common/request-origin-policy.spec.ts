import { describe, expect, it } from 'vitest';
import { isTrustedHost, refuseForeignRequest } from './request-origin-policy';

const configured = { CORS_ORIGIN: 'http://localhost:5188,https://kalio.example.com,tauri://localhost' };
const refuse = (headers: Record<string, string>, method = 'POST', env: NodeJS.ProcessEnv = configured, stateful = false) =>
  refuseForeignRequest({ method, headers: { host: '127.0.0.1:3016', ...headers } }, { env, stateful });

describe('request origin policy', () => {
  it.each(['localhost:3016', 'LOCALHOST:3016', 'localhost.', '127.0.0.1', '[::1]:3016', '192.168.1.20:3016', 'kalio-api:3016', 'host.docker.internal:3016', 'app.localhost', 'kalio.example.com'])(
    'knows its own address %s', (host) => expect(isTrustedHost(host, configured)).toBe(true));

  it.each([undefined, '', 'evil.example', '127.0.0.1.evil.example:3016', 'localhost.evil.example', 'kalio.example.com.evil.example', 'user@localhost', 'localhost/x', 'a b'])(
    'does not know %j', (host) => expect(isTrustedHost(host, configured)).toBe(false));

  it('refuses an unknown host even for reads (DNS rebinding)', () => {
    expect(refuse({ host: 'evil.example:3016' }, 'GET')).toBe('HOST_NOT_ALLOWED');
    expect(refuse({ host: 'evil.example:3016', origin: 'http://evil.example:3016' })).toBe('HOST_NOT_ALLOWED');
  });

  it.each(['https://evil.example', 'null', 'http://127.0.0.1:9999', 'http://localhost.evil.example:5188', 'file://', 'tauri://evil', ''])(
    'refuses writes and sockets from %j', (origin) => {
      expect(refuse({ origin })).toBe('ORIGIN_NOT_ALLOWED');
      expect(refuse({ origin }, 'GET', configured, true)).toBe('ORIGIN_NOT_ALLOWED');
    });

  it.each(['http://localhost:5188', 'http://127.0.0.1:5188', 'https://kalio.example.com', 'tauri://localhost', 'http://127.0.0.1:3016'])(
    'accepts writes and sockets from %s', (origin) => {
      expect(refuse({ origin })).toBeNull();
      expect(refuse({ origin }, 'GET', configured, true)).toBeNull();
    });

  it('knows the API on another port of the configured domain', () => {
    const split = { CORS_ORIGIN: 'https://kalio.example.com:5188' };
    const from = (origin: string, method?: string, stateful?: boolean) => refuse({ host: 'kalio.example.com:3016', origin }, method, split, stateful);
    expect(from('https://kalio.example.com:5188')).toBeNull();
    expect(from('https://kalio.example.com:5188', 'GET', true)).toBeNull();
    expect(from('https://kalio.example.com:9999')).toBe('ORIGIN_NOT_ALLOWED');
  });

  it('accepts the same address on the local network, but not another port on it', () => {
    expect(refuse({ host: '192.168.1.20:3016', origin: 'http://192.168.1.20:3016' })).toBeNull();
    expect(refuse({ host: '192.168.1.20:3016', origin: 'http://192.168.1.20:8080' })).toBe('ORIGIN_NOT_ALLOWED');
  });

  it('accepts tools that send no Origin, but not a cross-site browser request', () => {
    expect(refuse({})).toBeNull();
    expect(refuse({ 'sec-fetch-site': 'cross-site' })).toBe('ORIGIN_NOT_ALLOWED');
  });

  it('leaves reads to the CORS headers', () => {
    expect(refuse({ origin: 'https://evil.example' }, 'GET')).toBeNull();
  });

  it.each([{}, { CORS_ORIGIN: '*' }])('trusts only this computer with %j', (env) => {
    expect(refuse({ origin: 'http://localhost:4173' }, 'POST', env)).toBeNull();
    expect(refuse({ origin: 'https://evil.example' }, 'POST', env)).toBe('ORIGIN_NOT_ALLOWED');
  });

  it('accepts the origins of the protected decision settings', () => {
    const env = { CORS_ORIGIN: 'http://localhost:5188', KALIO_DECISION_FRONTEND_ORIGINS: 'https://desk.example.com' };
    expect(refuse({ origin: 'https://desk.example.com' }, 'POST', env)).toBeNull();
    expect(refuse({ origin: 'http://localhost:7777' }, 'POST', env)).toBe('ORIGIN_NOT_ALLOWED');
  });
});
