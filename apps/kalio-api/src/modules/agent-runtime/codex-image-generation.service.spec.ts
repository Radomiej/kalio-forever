import { beforeAll, describe, it, expect, vi } from 'vitest';
import sharp from 'sharp';
import { CodexImageGenerationService } from './codex-image-generation.service';
import type { CodexAppServerConnection, CodexServerNotification } from './codex-app-server.host';
import { CodexAppServerHost } from './codex-app-server.host';
import { ExecutionProfileService } from './execution-profile.service';
import { CodexMcpPolicyService } from './codex-mcp-policy.service';

let png: string;
beforeAll(async () => {
  png = (await sharp({ create: { width: 1, height: 1, channels: 4, background: '#ffffff' } }).png().toBuffer()).toString('base64');
});
function setup(accountType: string | null = 'chatgpt', result = png) {
  const listeners = new Set<(event: CodexServerNotification) => void>();
  const emit = (method: string, params: unknown) => listeners.forEach(fn => fn({ method, params }));
  const rpc = vi.fn(async (method: string, input: Record<string, unknown>) => {
    if (method === 'account/read') return { account: accountType ? { type: accountType } : null };
    if (method === 'thread/start') return { thread: { id: 'image-thread' }, activePermissionProfile: { id: input['permissions'] } };
    if (method === 'turn/start') {
      emit('item/completed', { threadId: 'image-thread', turnId: 'image-turn', item: { type: 'imageGeneration', status: 'completed', result, savedPath: '/never/read/this.png' } });
      emit('turn/completed', { threadId: 'image-thread', turn: { id: 'image-turn', status: 'completed' } });
      return { turn: { id: 'image-turn' } };
    }
    return {};
  });
  const connection: CodexAppServerConnection = { processEpoch: 'epoch', request: rpc, notify: vi.fn(), respond: vi.fn(), close: vi.fn(),
    onNotification: fn => { listeners.add(fn); return () => listeners.delete(fn); }, onRequest: () => vi.fn() };
  const host = { getConnection: vi.fn().mockResolvedValue(connection), registerThread: vi.fn(), unregisterThread: vi.fn() };
  const profiles = { assertEnabled: vi.fn().mockResolvedValue({ id: 'profile', kind: 'codex-app-server', model: 'gpt-5.4', authProfileId: 'chatgpt-default' }) };
  const policy = { get: vi.fn().mockResolvedValue({ inheritConfiguredMcp: false, source: 'default' }) };
  return { rpc, host, profiles, policy, service: new CodexImageGenerationService(host as unknown as CodexAppServerHost, profiles as unknown as ExecutionProfileService, policy as unknown as CodexMcpPolicyService) };
}
const request = { executionProfileId: 'profile', prompt: 'edit the image', size: '1024x1024', quality: 'high' as const, outputFormat: 'webp' as const };
describe('Native ChatGPT image generation adapter', () => {
  it('keeps image turns inside a verified minimal read profile without a legacy sandbox override', async () => {
    const f = setup();
    await f.service.generate(request);
    const start = f.rpc.mock.calls.find(([method]) => method === 'thread/start') as unknown as [string, Record<string, unknown>];
    const permissions = start[1]['permissions'];
    expect(permissions).toEqual(expect.stringMatching(/^kalio_native_/));
    expect(start[1]).toMatchObject({ config: { [`permissions.${String(permissions)}`]: {
      filesystem: { ':root': 'deny', ':minimal': 'read' }, network: { enabled: false },
    } } });
    expect(start[1]).not.toHaveProperty('sandbox');
    const turn = f.rpc.mock.calls.find(([method]) => method === 'turn/start') as unknown as [string, Record<string, unknown>];
    expect(turn[1]).not.toHaveProperty('sandboxPolicy');
  });

  it('reuses profile login, creates an ephemeral thread, and reports decoded dimensions and requested format', async () => {
    const f = setup();
    const result = await f.service.generate(request);
    expect(result).toMatchObject({ width: 1, height: 1, format: 'webp', mimeType: 'image/webp', model: 'gpt-5.4' });
    expect(result.bytes.length).toBeGreaterThan(0);
    expect(f.host.getConnection).toHaveBeenCalledWith('chatgpt-default', 'read-only');
    expect(f.rpc).toHaveBeenCalledWith('thread/start', expect.objectContaining({ ephemeral: true, dynamicTools: [], approvalPolicy: 'never' }));
    expect(f.rpc).toHaveBeenCalledWith('thread/unsubscribe', { threadId: 'image-thread' });
    expect(f.host.unregisterThread).toHaveBeenCalledWith('chatgpt-default', 'image-thread');
  });

  it.each([null, 'apiKey'])('rejects %s login without starting an inference turn', async type => {
    const f = setup(type);
    await expect(f.service.generate(request)).rejects.toThrow('Sign in with ChatGPT');
    expect(f.rpc).not.toHaveBeenCalledWith('thread/start', expect.anything());
  });

  it('rejects another kind of agent', async () => {
    const f = setup(); f.profiles.assertEnabled.mockResolvedValue({ id: 'profile', kind: 'claude-agent-sdk' });
    await expect(f.service.generate(request)).rejects.toThrow('enabled ChatGPT');
    expect(f.host.getConnection).not.toHaveBeenCalled();
  });

  it('rejects malformed image data and still unloads the thread', async () => {
    const f = setup('chatgpt', 'not-image!');
    await expect(f.service.generate(request)).rejects.toThrow('invalid');
    expect(f.host.unregisterThread).toHaveBeenCalled();
  });

  it('refuses inherited MCP servers before opening an image connection', async () => {
    const f = setup();
    f.policy.get.mockResolvedValue({ inheritConfiguredMcp: true, source: 'settings' });
    await expect(f.service.generate(request)).rejects.toThrow('Disable inherited MCP servers');
    expect(f.policy.get).toHaveBeenCalledWith('chatgpt-default');
    expect(f.host.getConnection).not.toHaveBeenCalled();
    expect(f.rpc).not.toHaveBeenCalled();
  });
});
