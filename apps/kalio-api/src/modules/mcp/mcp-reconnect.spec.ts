import { mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MCPService } from './mcp.service';
import type { DrizzleService } from '../../database/drizzle.service';
import type { KalioConfigService } from '../../config/kalio-config.service';

/** A real stdio server: logs its pid and exits at once while the file `down` exists. */
const SERVER = `
const fs = require('fs'); const dir = process.argv[2];
fs.appendFileSync(dir + '/pids', process.pid + '\\n');
if (fs.existsSync(dir + '/down')) process.exit(1);
require('readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method } = JSON.parse(line);
  if (id === undefined) return;
  const result = method === 'initialize'
    ? { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'fixture', version: '1' } }
    : { tools: [{ name: 'ping', inputSchema: { type: 'object' } }] };
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\\n');
});`;

const isRunning = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

describe('MCP server that drops (C3)', () => {
  let dir: string;
  let service: MCPService;
  const pids = () => readFileSync(join(dir, 'pids'), 'utf8').trim().split('\n').map(Number);
  const running = () => pids().filter(isRunning);
  const status = async () => (await service.findAll())[0]!.status;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'kalio-mcp-'));
    writeFileSync(join(dir, 'server.cjs'), SERVER);
    // Reconnect delays (2 s and more) are shortened; the rest of the timing is real.
    const realSetTimeout = globalThis.setTimeout;
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((run: () => void, ms?: number, ...args: []) =>
      realSetTimeout(run, ms !== undefined && ms >= 2_000 && ms <= 60_000 && new Error().stack?.includes('attemptRestart') ? 30 : ms, ...args)) as typeof setTimeout);
    const config = { getEffectiveConfig: async () => ({ config: { mcp_servers: { fixture: { command: process.execPath, args: [join(dir, 'server.cjs'), dir] } } }, layers: [] }),
      invalidateCache: () => undefined } as unknown as KalioConfigService;
    const noRows = { from: () => Object.assign(Promise.resolve([]), { where: async () => [] }) };
    service = new MCPService({ db: { select: () => noRows } } as unknown as DrizzleService, config);
    await service.onModuleInit();
    expect(await status()).toBe('connected');
  });

  afterEach(async () => {
    await service.onModuleDestroy();
    vi.restoreAllMocks();
    rmSync(dir, { recursive: true, force: true });
  });

  it('is retried until it is back, not only once', async () => {
    writeFileSync(join(dir, 'down'), '');
    process.kill(pids()[0]!);
    await vi.waitFor(() => expect(pids().length).toBeGreaterThanOrEqual(4), { timeout: 5_000 });
    unlinkSync(join(dir, 'down'));
    await vi.waitFor(async () => expect(await status()).toBe('connected'), { timeout: 5_000 });
    expect(running()).toHaveLength(1);
  });

  it('a manual restart leaves exactly one process', async () => {
    await service.restartServer('toml::fixture');
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(await status()).toBe('connected');
    expect(pids()).toHaveLength(2);
    await vi.waitFor(() => expect(running()).toHaveLength(1));
  });

  it('a server that stopped answering is closed before a new one starts', async () => {
    const internals = service as unknown as { handles: Map<string, { client: { listTools(): Promise<unknown> } }>; healthCheckAll(): Promise<void> };
    vi.spyOn(internals.handles.get('toml::fixture')!.client, 'listTools').mockRejectedValue(new Error('Request timed out'));
    await internals.healthCheckAll();
    await vi.waitFor(() => expect(pids()).toHaveLength(2), { timeout: 5_000 });
    await vi.waitFor(async () => expect(await status()).toBe('connected'));
    await vi.waitFor(() => expect(running()).toHaveLength(1));
  });

  it('is not started again when it is switched off while the old connection closes', async () => {
    type Handle = { status: string; client: { listTools(): Promise<unknown> } };
    const internals = service as unknown as { handles: Map<string, Handle>; healthCheckAll(): Promise<void>; closeConnection(handle: Handle): Promise<void> };
    const handle = internals.handles.get('toml::fixture')!;
    vi.spyOn(handle.client, 'listTools').mockRejectedValue(new Error('Request timed out'));
    const close = internals.closeConnection.bind(service);
    const closing = vi.spyOn(internals, 'closeConnection').mockImplementation(async (closed) => { await close(closed); closed.status = 'disconnected'; });
    await internals.healthCheckAll();
    await vi.waitFor(() => expect(closing).toHaveBeenCalled(), { timeout: 5_000 });
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(pids()).toHaveLength(1);
  });
});
