import { Injectable, Logger } from '@nestjs/common';
import { basename } from 'node:path';
import { MAX_VIDEO_BYTES, videoMimeType } from '../../common/utils/video-files.util';
import { VFSService } from '../vfs/vfs.service';
import { askAboutVideo, deleteVideo, OPENAI_VIDEO_MODEL, uploadVideo, type VideoUsage } from './openai-video.client';
import { OpenAiVideoKeyService } from './openai-video-key.service';

const WATCH_TIMEOUT_MS = 5 * 60_000;
const DELETE_TIMEOUT_MS = 30_000;

export const NO_OPENAI_KEY_MESSAGE = 'video_watch needs an OpenAI API key. Add one in Settings → LLM Settings '
  + '(provider OpenAI, default base URL) or in Settings → Image Generation (provider OpenAI). '
  + 'A ChatGPT / Codex login is not an API key.';

export interface WatchVideoRequest {
  vfsSessionId: string;
  path: string;
  question: string;
  abortSignal?: AbortSignal;
}

export interface WatchVideoResult {
  answer: string;
  path: string;
  model: string;
  usage: VideoUsage;
  warning?: string;
}

@Injectable()
export class VideoService {
  private readonly logger = new Logger(VideoService.name);

  constructor(
    private readonly vfs: VFSService,
    private readonly keys: OpenAiVideoKeyService,
  ) {}

  async watch({ vfsSessionId, path, question, abortSignal }: WatchVideoRequest): Promise<WatchVideoResult> {
    const mimeType = videoMimeType(path);
    if (!mimeType) throw new Error(`File is not a supported video (mp4, webm, mov): ${path}`);

    const size = this.vfs.fileSize(vfsSessionId, path);
    if (size === 0) throw new Error(`Video file is empty: ${path}`);
    if (size > MAX_VIDEO_BYTES) {
      throw new Error(`Video is too large: ${(size / 1024 / 1024).toFixed(1)} MB, the limit is ${MAX_VIDEO_BYTES / 1024 / 1024} MB.`);
    }

    const apiKey = await this.keys.resolve();
    if (!apiKey) throw new Error(NO_OPENAI_KEY_MESSAGE);
    abortSignal?.throwIfAborted();

    const timeout = AbortSignal.timeout(WATCH_TIMEOUT_MS);
    const signal = abortSignal ? AbortSignal.any([abortSignal, timeout]) : timeout;
    // The upload ignores a user abort on purpose: cancelling it mid-flight would lose the id we need to delete.
    const fileId = await uploadVideo(apiKey, this.vfs.readBinary(vfsSessionId, path), basename(path), mimeType, timeout);

    let outcome: { answer: string; usage: VideoUsage };
    try {
      signal.throwIfAborted();
      outcome = await askAboutVideo(apiKey, fileId, question, signal);
    } catch (err) {
      const warning = await this.remove(apiKey, fileId);
      const reason = timeout.aborted
        ? `Watching the video timed out after ${WATCH_TIMEOUT_MS / 1000} s`
        : err instanceof Error ? err.message : String(err);
      throw new Error(warning ? `${reason}. ${warning}` : reason, { cause: err });
    }

    const warning = await this.remove(apiKey, fileId);
    this.logger.log(`[video] Watched ${path} with ${OPENAI_VIDEO_MODEL} (${outcome.usage.totalTokens} tokens)`);
    return { ...outcome, path, model: OPENAI_VIDEO_MODEL, ...(warning ? { warning } : {}) };
  }

  /** Deletes the uploaded film. Returns a warning for the user when that fails. */
  private async remove(apiKey: string, fileId: string): Promise<string | undefined> {
    try {
      await deleteVideo(apiKey, fileId, AbortSignal.timeout(DELETE_TIMEOUT_MS));
      return undefined;
    } catch (err) {
      this.logger.error(`[video] Failed to delete uploaded file ${fileId}`, err instanceof Error ? err.stack : String(err));
      return `The uploaded video could not be deleted from OpenAI (file ${fileId}); it is set to expire after one hour.`;
    }
  }
}
