import { Injectable } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { extname } from 'node:path';
import type { ToolCallRequest } from '@kalio/types';
import { VFSService } from '../../vfs/vfs.service';
import { Tool } from '../../../common/decorators/tool.decorator';
import { AllowedPathsService } from '../../allowed-paths/allowed-paths.service';

function stringArg(args: ToolCallRequest['args'], name: string, allowEmpty: boolean): string {
  const value = args[name];
  if (typeof value !== 'string' || (!allowEmpty && value.length === 0)) {
    throw new Error(`INVALID_ARGS: ${name} must be a ${allowEmpty ? '' : 'non-empty '}string`);
  }
  return value;
}

function countOccurrences(haystack: string, needle: string): number {
  let count = 0;
  for (let index = haystack.indexOf(needle); index >= 0; index = haystack.indexOf(needle, index + needle.length)) count += 1;
  return count;
}

const sha256 = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');

/**
 * Replace an exact text span in an existing project file. Unlike fs_write it never
 * rewrites untouched lines, so agents cannot silently reformat or re-encode a file.
 */
@Injectable()
@Tool({
  name: 'fs_edit',
  domain: 'file_system',
  description: 'Edit an existing file by replacing an exact text span. oldText must match the file exactly (including indentation) and occur once, unless replaceAll is true. Prefer this over fs_write for changes to existing files: only the matched text changes. Read the file first. Path must be inside an allowed directory.',
  parameters: {
    type: 'object',
    required: ['path', 'oldText', 'newText'],
    properties: {
      path: { type: 'string', description: 'Absolute or workspace-relative path of the existing file.' },
      oldText: { type: 'string', description: 'Exact text to replace, copied from the file. Include enough surrounding lines to make it unique.' },
      newText: { type: 'string', description: 'Replacement text (may be empty to delete oldText).' },
      replaceAll: { type: 'boolean', description: 'Replace every occurrence instead of requiring exactly one. Default false.' },
      expectedSha256: { type: 'string', description: 'Optional SHA-256 of the current file content; the edit is refused when the file changed.' },
      reason: { type: 'string', description: 'Short reason for the edit, shown to the approver.' },
    },
  },
  requiresConfirmation: true,
})
export class FsEditTool {
  constructor(private readonly allowedPaths: AllowedPathsService, private readonly vfs: VFSService) {}

  async execute(request: ToolCallRequest): Promise<{ path: string; replacements: number; sha256: string }> {
    const rawPath = stringArg(request.args, 'path', false).trim();
    let oldText = stringArg(request.args, 'oldText', false);
    let newText = stringArg(request.args, 'newText', true);
    const replaceAll = request.args['replaceAll'] === true;
    const expected = request.args['expectedSha256'];

    const scope = await this.vfs.resolveFilesystemPath(request.sessionId, rawPath);
    const absPath = scope.path;
    const allowed = scope.sandboxRoot !== undefined || await this.allowedPaths.isAllowed(absPath);
    if (!allowed) throw new Error('ACCESS_DENIED: path is outside allowed roots');

    let current: string;
    try {
      current = readFileSync(absPath, 'utf8');
    } catch {
      throw new Error(`FILE_NOT_FOUND: ${absPath} does not exist; use fs_write to create new files`);
    }
    if (typeof expected === 'string' && expected.length > 0 && expected.toLowerCase() !== sha256(current)) {
      throw new Error('STALE_FILE: the file changed since it was read (expectedSha256 mismatch); read it again');
    }
    // Models usually send LF; keep a CRLF file CRLF instead of failing or mixing line endings.
    if (!current.includes(oldText) && current.includes('\r\n') && !oldText.includes('\r\n')) {
      oldText = oldText.replace(/\n/g, '\r\n');
      newText = newText.replace(/\r?\n/g, '\r\n');
    }
    const occurrences = countOccurrences(current, oldText);
    if (occurrences === 0) {
      throw new Error('NO_MATCH: oldText was not found in the file; read the file and copy the exact text, including indentation');
    }
    if (occurrences > 1 && !replaceAll) {
      throw new Error(`AMBIGUOUS_MATCH: oldText occurs ${occurrences} times; add surrounding lines to make it unique or set replaceAll`);
    }
    const next = replaceAll ? current.split(oldText).join(newText) : current.replace(oldText, () => newText);
    if (extname(absPath).toLowerCase() === '.json') {
      try {
        JSON.parse(next);
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        throw new Error(`INVALID_JSON: refusing to write malformed JSON to ${absPath}: ${detail}`, { cause: err });
      }
    }
    writeFileSync(absPath, next, 'utf8');
    return { path: absPath, replacements: replaceAll ? occurrences : 1, sha256: sha256(next) };
  }
}
