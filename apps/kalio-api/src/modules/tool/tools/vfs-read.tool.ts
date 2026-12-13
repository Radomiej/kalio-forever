import { Injectable } from '@nestjs/common';
import type { ToolCallRequest } from '@kalio/types';
import { Tool } from '../../../common/decorators/tool.decorator';
import { VFSService } from '../../vfs/vfs.service';
import { countLines, getLineArg, selectLineRange } from './line-range.utils';

function getFilePathArg(args: ToolCallRequest['args']): string {
  const rawFilePath = args['filePath'];
  if (typeof rawFilePath !== 'string' || rawFilePath.trim().length === 0) {
    throw new Error('INVALID_FILE_PATH: filePath must be a non-empty string');
  }
  return rawFilePath.trim();
}

@Injectable()
@Tool({
  name: 'vfs_read',
  domain: 'vfs',
  description: 'Read the contents of a file from the conversation virtual filesystem. The result reports `lines`, the total line count. '
    + 'Long content may be cut in context and then ends with "...[truncated N chars for context safety]": read the rest with '
    + 'startLine/endLine, and request a smaller range if a page is still cut.',
  parameters: {
    type: 'object',
    required: ['filePath'],
    properties: {
      filePath: { type: 'string', description: 'Path relative to the workspace' },
      startLine: { type: 'integer', description: 'Optional: 1-based start line (inclusive). Out-of-range values are clamped to the file; the result reports the range returned.' },
      endLine: { type: 'integer', description: 'Optional: 1-based end line (inclusive). A value past the end returns up to the last line.' },
    },
  },
})
export class VFSReadTool {
  constructor(private readonly vfs: VFSService) {}

  async execute(request: ToolCallRequest): Promise<VFSReadToolResult> {
    const sessionId = request.vfsSessionId ?? request.sessionId;
    const filePath = getFilePathArg(request.args);
    const startLine = getLineArg(request.args, 'startLine');
    const endLine = getLineArg(request.args, 'endLine');
    const result = this.vfs.readFile(sessionId, filePath);
    if (startLine === undefined && endLine === undefined) {
      return { filePath: result.filePath, content: result.content, lines: countLines(result.content) };
    }
    return { filePath: result.filePath, ...selectLineRange(result.content, startLine, endLine) };
  }
}

/** Local result shape, the same contract as `FsReadResult` (T-15). */
export interface VFSReadToolResult {
  filePath: string;
  content: string;
  /** Total number of lines in the file. */
  lines: number;
  /** 1-based inclusive range actually returned, present when a range was requested. */
  startLine?: number;
  endLine?: number;
  /** Explains any clamping or swapping applied to the requested range. */
  note?: string;
}
