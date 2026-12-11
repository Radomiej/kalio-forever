import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConflictException } from '@nestjs/common';
import { UpdatesService, isNewerVersion } from './updates.service';

function release(tag: string, extra: Record<string, unknown> = {}) {
  return new Response(JSON.stringify({ tag_name: tag, html_url: `https://github.com/Radomiej/kalio-forever/releases/tag/${tag}`, body: 'Notes', ...extra }));
}

describe('isNewerVersion', () => {
  it('compares dotted versions numerically', () => {
    expect(isNewerVersion('1.0.10', '1.0.9')).toBe(true);
    expect(isNewerVersion('v2.0.0', '1.9.9')).toBe(true);
    expect(isNewerVersion('1.0.6', '1.0.6')).toBe(false);
    expect(isNewerVersion('1.0.5', '1.0.6')).toBe(false);
    expect(isNewerVersion('garbage', '1.0.6')).toBe(false);
  });
});

describe('UpdatesService', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('reports a newer stable release and that a source checkout cannot auto-update', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(release('v99.0.0')));
    const status = await new UpdatesService({}).getStatus();
    expect(status).toMatchObject({ latestVersion: '99.0.0', updateAvailable: true, canAutoUpdate: false, error: null, notes: 'Notes' });
  });

  it('ignores prereleases and reports why no update is offered', async () => {
    const fetchMock = vi.fn().mockResolvedValue(release('v99.0.0', { prerelease: true }));
    vi.stubGlobal('fetch', fetchMock);
    const service = new UpdatesService({});
    const status = await service.getStatus();
    expect(status.updateAvailable).toBe(false);
    expect(status.error).toContain('No stable release');
  });

  it('never calls GitHub when the check is disabled, and tolerates network failure', async () => {
    const fetchMock = vi.fn().mockRejectedValue(new Error('offline'));
    vi.stubGlobal('fetch', fetchMock);
    expect((await new UpdatesService({ KALIO_UPDATE_CHECK: 'off' }).getStatus()).updateAvailable).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
    const failed = await new UpdatesService({}).getStatus();
    expect(failed).toMatchObject({ updateAvailable: false });
    expect(failed.error).toContain('offline');
  });

  it('refuses to apply when up to date or when there is no installed runtime', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(release('v0.0.1')));
    await expect(new UpdatesService({}).apply()).rejects.toBeInstanceOf(ConflictException);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(release('v99.0.0')));
    await expect(new UpdatesService({}).apply()).rejects.toThrow('installed Kalio runtime');
  });
});
