import { describe, expect, it, vi } from 'vitest';
import { Reflector } from '@nestjs/core';
import type { ToolCallRequest } from '@kalio/types';
import { TOOL_METADATA, type ToolOptions } from '../../../common/decorators/tool.decorator';
import type { VideoService } from '../../video/video.service';
import { VideoWatchTool } from './video-watch.tool';

const request = (args: Record<string, unknown>, over: Partial<ToolCallRequest> = {}): ToolCallRequest => ({
  sessionId: 'session-1', callId: 'call-1', toolName: 'video_watch', args, ...over,
}) as ToolCallRequest;

describe('VideoWatchTool', () => {
  const watch = vi.fn().mockResolvedValue({ answer: 'ok' });
  const tool = new VideoWatchTool({ watch } as unknown as VideoService);

  it('requires confirmation and says that it uploads and costs money', () => {
    const options = new Reflector().get<ToolOptions>(TOOL_METADATA, VideoWatchTool);
    expect(options.requiresConfirmation).toBe(true);
    expect(options.description).toContain('OpenAI');
    expect(options.description).toContain('costs money');
  });

  it('passes the VFS session, trimmed arguments and abort signal to the service', async () => {
    const { signal } = new AbortController();
    await tool.execute(request({ path: ' videos/a.mp4 ', question: ' What? ' }, { vfsSessionId: 'vfs-9', abortSignal: signal }));
    expect(watch).toHaveBeenLastCalledWith({ vfsSessionId: 'vfs-9', path: 'videos/a.mp4', question: 'What?', abortSignal: signal });

    await tool.execute(request({ path: 'a.mp4', question: 'q' }));
    expect(watch).toHaveBeenLastCalledWith(expect.objectContaining({ vfsSessionId: 'session-1' }));
  });

  it.each([
    [{ question: 'q' }, 'INVALID_PATH'],
    [{ path: 'a.mp4', question: '   ' }, 'INVALID_QUESTION'],
  ])('rejects %j', async (args, code) => {
    watch.mockClear();
    await expect(tool.execute(request(args))).rejects.toThrow(code);
    expect(watch).not.toHaveBeenCalled();
  });
});
