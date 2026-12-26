import { Injectable, Logger } from '@nestjs/common';
import sharp from 'sharp';
import type { ChatAttachment, LLMImagePart, LLMTextPart } from '@kalio/types';
import { VFSService } from '../vfs/vfs.service';

const MAX_LONG_SIDE = 1568;            // px — Anthropic guidance, also safe for OpenAI/Gemini
const RESIZE_THRESHOLD_BYTES = 1 << 20; // 1 MB — re-encode anything larger
const HARD_CEILING_BYTES = 5 << 20;     // 5 MB — final base64 cap; reject if exceeded
const JPEG_QUALITY = 85;

const IMAGE_MIME_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);

export class ImageHydrationError extends Error {
  constructor(public readonly code: 'PAYLOAD_TOO_LARGE' | 'UNSUPPORTED_MIME', message: string) {
    super(message);
    this.name = 'ImageHydrationError';
  }
}

/**
 * Reads attachments from the per-session VFS, optionally downscales large
 * images, and produces OpenAI-compatible multimodal `image_url` parts.
 *
 * Wire-level output shape:
 *   { type: 'image_url', image_url: { url: 'data:<mime>;base64,...' } }
 *
 * The hydrator never goes outside `VFSService` for filesystem access, so the
 * same path-traversal sandbox protects image reads.
 */
@Injectable()
export class ImageHydratorService {
  private readonly logger = new Logger(ImageHydratorService.name);

  constructor(private readonly vfs: VFSService) {}

  async hydrate(sessionId: string, attachments: ChatAttachment[]): Promise<LLMImagePart[]> {
    const parts: LLMImagePart[] = [];
    for (const att of attachments) {
      if (!IMAGE_MIME_TYPES.has(att.mimeType)) {
        throw new ImageHydrationError('UNSUPPORTED_MIME', `Unsupported attachment mime type: ${att.mimeType}`);
      }
      const part = await this.hydrateOne(sessionId, att);
      parts.push(part);
    }
    return parts;
  }

  /**
   * For chat history: an image that was deleted or cannot be read becomes a short note.
   * One bad attachment must not make every later message of the chat fail.
   */
  async hydrateHistory(sessionId: string, attachments: ChatAttachment[]): Promise<Array<LLMImagePart | LLMTextPart>> {
    return Promise.all(attachments.map(async (attachment) => {
      try {
        return (await this.hydrate(sessionId, [attachment]))[0]!;
      } catch (error) {
        const deleted = (error as NodeJS.ErrnoException).code === 'VFS_FILE_NOT_FOUND';
        if (!deleted && !(error instanceof ImageHydrationError)) throw error;
        const reason = deleted ? 'the file was deleted' : (error as Error).message;
        this.logger.warn(`Attachment ${attachment.path} of session ${sessionId} left out: ${reason}`);
        return { type: 'text' as const, text: `[The attached image ${attachment.path} is not available: ${reason}.]` };
      }
    }));
  }

  private async hydrateOne(sessionId: string, att: ChatAttachment): Promise<LLMImagePart> {
    const raw = this.vfs.readBinary(sessionId, att.path);

    let outBuffer: Buffer = raw;
    let outMime: string = att.mimeType;

    const needsResize = raw.length > RESIZE_THRESHOLD_BYTES || (await this.exceedsDimensions(raw));
    if (needsResize) {
      outBuffer = await sharp(raw)
        .rotate() // honour EXIF orientation
        .resize({
          width: MAX_LONG_SIDE,
          height: MAX_LONG_SIDE,
          fit: 'inside',
          withoutEnlargement: true,
        })
        .jpeg({ quality: JPEG_QUALITY })
        .toBuffer();
      outMime = 'image/jpeg';
      this.logger.debug(
        `Hydrated ${att.path}: ${raw.length} → ${outBuffer.length} bytes (resized + jpeg q${JPEG_QUALITY})`,
      );
    }

    // Check raw buffer size (not base64 character length) against ceiling
    if (outBuffer.length > HARD_CEILING_BYTES) {
      throw new ImageHydrationError(
        'PAYLOAD_TOO_LARGE',
        `Image ${att.path} exceeds ${HARD_CEILING_BYTES} bytes after resize (${outBuffer.length} bytes)`,
      );
    }
    const base64 = outBuffer.toString('base64');
    return {
      type: 'image_url',
      image_url: { url: `data:${outMime};base64,${base64}` },
    };
  }

  private async exceedsDimensions(buffer: Buffer): Promise<boolean> {
    try {
      const meta = await sharp(buffer).metadata();
      const w = meta.width ?? 0;
      const h = meta.height ?? 0;
      return Math.max(w, h) > MAX_LONG_SIDE;
    } catch (err) {
      throw new ImageHydrationError(
        'UNSUPPORTED_MIME',
        `Failed to read image metadata: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
}
