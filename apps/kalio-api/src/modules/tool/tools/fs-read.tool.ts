import { Injectable } from '@nestjs/common';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { VFSService } from '../../vfs/vfs.service';
import type { ToolCallRequest } from '@kalio/types';
import { Tool } from '../../../common/decorators/tool.decorator';
import { AllowedPathsService } from '../../allowed-paths/allowed-paths.service';

const MAX_BYTES = 512 * 1024; // 512 KB cap for a whole-file read and for any returned slice
const MAX_RANGED_FILE_BYTES = 32 * 1024 * 1024; // a line range may come from a larger file

function getPathArg(args: ToolCallRequest['args']): string {
  const rawPath = args['path'];
  if (typeof rawPath !== 'string' || rawPath.trim().length === 0) {
    throw new Error('INVALID_PATH: path must be a non-empty string');
  }
  return rawPath.trim();
}

const LINE_ARG_ALIASES = {
  startLine: ['startLine', 'start_line', 'start', 'fromLine', 'from'],
  endLine: ['endLine', 'end_line', 'end', 'toLine', 'to'],
} as const;

/**
 * Line bounds are hints, not contracts: accept numeric strings, common aliases and
 * fractional values, and clamp later against the real file length. Only a value that
 * is not a number at all is rejected, because guessing it would read the wrong range.
 */
function getLineArg(args: ToolCallRequest['args'], key: 'startLine' | 'endLine'): number | undefined {
  const alias = LINE_ARG_ALIASES[key].find((name) => args[name] !== undefined && args[name] !== null && args[name] !== '');
  if (alias === undefined) {
    return undefined;
  }
  const rawValue = args[alias];
  const value = typeof rawValue === 'string' ? Number(rawValue.trim()) : rawValue;
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`INVALID_LINE: ${key} must be a number`);
  }
  return Math.max(1, Math.floor(value));
}

@Injectable()
@Tool({
  name: 'fs_read',
  domain: 'file_system',
  description: 'Read the contents of a file from the local filesystem. Use this only for files; use fs_list for directories. Path must be inside an allowed directory.',
  parameters: {
    type: 'object',
    required: ['path'],
    properties: {
      path: { type: 'string', description: 'Absolute or workspace-relative file path to read. Must point to a file, not a directory.' },
      startLine: { type: 'integer', description: 'Optional: 1-based start line (inclusive). Out-of-range values are clamped to the file; the result reports the range returned.' },
      endLine: { type: 'integer', description: 'Optional: 1-based end line (inclusive). A value past the end returns up to the last line.' },
    },
  },
  requiresConfirmation: false,
})
export class FsReadTool {
  constructor(private readonly allowedPaths: AllowedPathsService, private readonly vfs: VFSService) {}

  async execute(request: ToolCallRequest): Promise<FsReadResult> {
    const rawPath = getPathArg(request.args);
    const startLine = getLineArg(request.args, 'startLine');
    const endLine = getLineArg(request.args, 'endLine');

    const scope = await this.vfs.resolveFilesystemPath(request.sessionId, rawPath);
    const absPath = scope.path;
    const allowed = scope.sandboxRoot !== undefined || await this.allowedPaths.isAllowed(absPath);
    if (!allowed) {
      throw new Error(`ACCESS_DENIED: path is outside allowed roots`);
    }
    if (!existsSync(absPath)) throw new Error(`NOT_FOUND: ${rawPath}`);

    const stat = statSync(absPath);
    if (!stat.isFile()) throw new Error(`NOT_A_FILE: ${rawPath}. Use fs_list for directories.`);
    const ranged = startLine !== undefined || endLine !== undefined;
    if (!ranged && stat.size > MAX_BYTES) {
      throw new Error(`FILE_TOO_LARGE: ${stat.size} bytes exceeds 512KB limit; pass startLine/endLine to read a range`);
    }
    if (ranged && stat.size > MAX_RANGED_FILE_BYTES) {
      throw new Error(`FILE_TOO_LARGE: ${stat.size} bytes exceeds the 32MB limit for ranged reads`);
    }

    const raw = readFileSync(absPath, 'utf8');
    const allLines = raw.split('\n');
    const total = allLines.length;

    if (startLine === undefined && endLine === undefined) {
      return { path: absPath, content: raw, lines: total };
    }

    // Clamp instead of failing, but say so: a silent truncation (BUG-7) must stay visible.
    let requestedStart = startLine ?? 1;
    let requestedEnd = endLine ?? total;
    const notes: string[] = [];
    if (startLine !== undefined && endLine !== undefined && requestedEnd < requestedStart) {
      [requestedStart, requestedEnd] = [requestedEnd, requestedStart];
      notes.push('startLine and endLine were swapped');
    }
    if (requestedStart > total) {
      notes.push(`startLine ${requestedStart} is past the end of the file; returned the last line`);
      requestedStart = total;
    }
    if (requestedEnd > total) {
      notes.push(`endLine ${requestedEnd} clamped to file length`);
      requestedEnd = total;
    }
    const content = allLines.slice(requestedStart - 1, requestedEnd).join('\n');
    if (Buffer.byteLength(content, 'utf8') > MAX_BYTES) {
      throw new Error(`RANGE_TOO_LARGE: lines ${requestedStart}-${requestedEnd} exceed 512KB; request a smaller range`);
    }
    const result: FsReadResult = {
      path: absPath,
      content,
      lines: total,
      startLine: requestedStart,
      endLine: requestedEnd,
    };
    if (notes.length > 0) {
      result.note = `File has ${total} lines; ${notes.join('; ')}.`;
    }
    return result;
  }
}

export interface FsReadResult {
  path: string;
  content: string;
  /** Total number of lines in the file. */
  lines: number;
  /** 1-based inclusive range actually returned, present when a range was requested. */
  startLine?: number;
  endLine?: number;
  /** Explains any clamping or swapping applied to the requested range. */
  note?: string;
}
