import { request as httpRequest, type IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Body, Controller, Get, Module, Post, type INestApplication, type MiddlewareConsumer, type NestModule } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { WebSocketGateway } from '@nestjs/websockets';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { SocketIoAdapter } from '../adapters/socket-io.adapter';
import { normalizeCorsOrigins } from '../cors-origins';
import { applyRequestOriginPolicy } from './request-origin.middleware';

const writes: unknown[] = [];

@Controller('things')
class ThingsController {
  @Get() list() { return ['private']; }
  @Post() create(@Body() body: unknown) { writes.push(body); return { ok: true }; }
}

@WebSocketGateway()
class TestGateway {}

@Module({ controllers: [ThingsController], providers: [TestGateway] })
class TestModule implements NestModule {
  configure(consumer: MiddlewareConsumer) { applyRequestOriginPolicy(consumer); }
}

describe('request origin on a real server', () => {
  let app: INestApplication;
  let port: number;
  let own: string;

  const send = (method: string, path: string, headers: Record<string, string> = {}, body?: string) =>
    new Promise<{ status: number; headers: IncomingHttpHeaders; body: string }>((resolve, reject) => {
      const req = httpRequest({ host: '127.0.0.1', port, method, path, headers }, (res) => {
        let text = '';
        res.on('data', (chunk) => { text += chunk; });
        res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: text }));
      });
      req.on('upgrade', (res, socket) => { socket.destroy(); resolve({ status: res.statusCode ?? 0, headers: res.headers, body: '' }); });
      req.on('error', reject);
      req.end(body);
    });
  const upgrade = { connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-version': '13', 'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==' };
  const form = { 'content-type': 'application/x-www-form-urlencoded' };

  beforeAll(async () => {
    vi.stubEnv('CORS_ORIGIN', 'http://localhost:5188');
    const module = await Test.createTestingModule({ imports: [TestModule] }).compile();
    app = module.createNestApplication();
    app.setGlobalPrefix('api');
    app.enableCors({ origin: normalizeCorsOrigins(process.env['CORS_ORIGIN']) });
    app.useWebSocketAdapter(new SocketIoAdapter(app));
    await app.listen(0, '127.0.0.1');
    port = (app.getHttpServer().address() as AddressInfo).port;
    own = `http://127.0.0.1:${port}`;
  });
  beforeEach(() => { writes.length = 0; });
  afterAll(async () => { await app.close(); vi.unstubAllEnvs(); });

  it('refuses a form sent by another website before the handler runs', async () => {
    for (const origin of ['https://evil.example', 'null']) {
      const res = await send('POST', '/api/things', { ...form, origin }, 'name=x');
      expect(res.status).toBe(403);
      expect(JSON.parse(res.body)).toMatchObject({ code: 'ORIGIN_NOT_ALLOWED' });
    }
    expect(writes).toEqual([]);
  });

  it('refuses reads through an unknown host name', async () => {
    const res = await send('GET', '/api/things', { host: `evil.example:${port}` });
    expect(res.status).toBe(403);
    expect(res.body).toContain('CORS_ORIGIN');
    expect(res.body).not.toContain('private');
  });

  it('keeps the own page, the configured web address and command-line tools working', async () => {
    const callers: Record<string, string>[] = [{ origin: own }, { origin: 'http://127.0.0.1:5188' }, {}];
    for (const headers of callers) {
      expect((await send('POST', '/api/things', { ...form, ...headers }, 'name=x')).status).toBe(201);
    }
    expect((await send('GET', '/api/things', { origin: 'http://localhost:5188' })).headers['access-control-allow-origin']).toBe('http://localhost:5188');
    expect((await send('GET', '/api/things', { origin: 'https://evil.example' })).headers['access-control-allow-origin']).toBeUndefined();
  });

  it('checks the socket handshake on both transports', async () => {
    const polling = (headers: Record<string, string>) => send('GET', '/socket.io/?EIO=4&transport=polling', headers);
    const websocket = (headers: Record<string, string>) => send('GET', '/socket.io/?EIO=4&transport=websocket', { ...upgrade, ...headers });
    const foreign: Record<string, string>[] = [{ origin: 'https://evil.example' }, { origin: 'null' }, { host: 'evil.example' }];
    for (const headers of foreign) {
      expect((await polling(headers)).status).toBe(403);
      expect((await websocket(headers)).status).toBe(400); // Engine.IO answers a refused upgrade with 400.
    }
    expect((await polling({ origin: own })).status).toBe(200);
    expect((await websocket({ origin: 'http://localhost:5188' })).status).toBe(101);
    expect((await websocket({})).status).toBe(101);
  });
});
