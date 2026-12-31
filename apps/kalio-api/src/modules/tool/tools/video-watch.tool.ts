import { Injectable } from '@nestjs/common';
import type { ToolCallRequest } from '@kalio/types';
import { Tool } from '../../../common/decorators/tool.decorator';
import { VideoService, type WatchVideoResult } from '../../video/video.service';

function requiredString(args: ToolCallRequest['args'], name: string, code: string): string {
  const value = args[name];
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`${code}: ${name} must be a non-empty string`);
  }
  return value.trim();
}

@Injectable()
@Tool({
  name: 'video_watch',
  description: `Watch a video from the session VFS (picture and sound) and answer a question about it.
Works on any chat model: the film is uploaded to OpenAI, watched by a video-capable OpenAI model and the answer comes back as text.
Uploading sends the whole film to OpenAI and each call costs money, so the user has to confirm it. The uploaded copy is deleted afterwards.
Needs an OpenAI API key. Accepts mp4, webm and mov up to 100 MB. Ask everything you need in one question.`,
  parameters: {
    type: 'object',
    required: ['path', 'question'],
    properties: {
      path:     { type: 'string', description: 'Video path in session VFS (e.g. "videos/demo.mp4")' },
      question: { type: 'string', description: 'What to find out about the video, including what to look and listen for' },
    },
  },
  requiresConfirmation: true,
})
export class VideoWatchTool {
  constructor(private readonly video: VideoService) {}

  async execute(request: ToolCallRequest): Promise<WatchVideoResult> {
    return this.video.watch({
      vfsSessionId: request.vfsSessionId ?? request.sessionId,
      path: requiredString(request.args, 'path', 'INVALID_PATH'),
      question: requiredString(request.args, 'question', 'INVALID_QUESTION'),
      abortSignal: request.abortSignal,
    });
  }
}
