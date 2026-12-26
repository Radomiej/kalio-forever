import { Injectable } from '@nestjs/common';
import type { ToolCallRequest } from '@kalio/types';
import { Tool } from '../../../common/decorators/tool.decorator';
import { VFSService } from '../../vfs/vfs.service';
import { globToRegex } from './search.utils';
import { LineSearch, type SearchLimits } from './line-search';

@Injectable()
@Tool({
  name: 'vfs_grep_search',
  domain: 'vfs',
  description:
    'Search for text matches in files within the conversation virtual filesystem. ' +
    'Generated directories like node_modules, dist, coverage, and reports are skipped by the VFS listing. ' +
    'Returns matching lines with file paths and line numbers.',
  parameters: {
    type: 'object',
    required: ['query'],
    properties: {
      query: { type: 'string', description: 'Text or regex pattern to search for.' },
      isRegexp: { type: 'boolean', description: 'If true, treat query as a regex. Default: false.' },
      includePattern: {
        type: 'string',
        description: 'Glob pattern to filter files (e.g. "**/*.ts"). Default: all files.',
      },
      maxResults: { type: 'integer', description: 'Maximum number of results to return. Default: 50.' },
    },
  },
  requiresConfirmation: false,
})
export class VFSGrepSearchTool {
  constructor(private readonly vfs: VFSService) {}

  async execute(
    request: ToolCallRequest,
  ): Promise<{ matches: Array<{ file: string; line: number; text: string }>; total: number } & SearchLimits> {
    const sessionId = request.vfsSessionId ?? request.sessionId;
    const query = request.args['query'] as string;
    const isRegexp = (request.args['isRegexp'] as boolean) ?? false;
    const includePattern = request.args['includePattern'] as string | undefined;
    const maxResults = (request.args['maxResults'] as number) ?? 50;

    const listing = this.vfs.listFiles(sessionId);

    let search: LineSearch;
    try {
      search = new LineSearch(query, isRegexp);
    } catch {
      return { matches: [], total: 0 };
    }

    const globRe = includePattern ? globToRegex(includePattern) : null;

    const matches: Array<{ file: string; line: number; text: string }> = [];

    for (const file of listing.files) {
      if (matches.length >= maxResults || search.outOfTime) break;
      if (globRe && !globRe.test(file.path)) continue;

      let content: string;
      try {
        const read = this.vfs.readFile(sessionId, file.path);
        content = read.content;
      } catch {
        continue;
      }

      const found = await search.find(file.path, content, maxResults - matches.length);
      matches.push(...found.map((hit) => ({ file: file.path, ...hit })));
    }

    return { matches, total: matches.length, ...search.limits() };
  }
}

@Injectable()
@Tool({
  name: 'vfs_file_search',
  domain: 'vfs',
  description:
    'Find files matching a glob pattern in the conversation virtual filesystem. ' +
    'Generated directories like node_modules, dist, coverage, and reports are skipped by the VFS listing. ' +
    'Returns relative file paths within the session workspace.',
  parameters: {
    type: 'object',
    required: ['pattern'],
    properties: {
      pattern: { type: 'string', description: 'Glob pattern to match (e.g. "**/*.ts", "notes/*.md").' },
      maxResults: { type: 'integer', description: 'Maximum number of results. Default: 100.' },
    },
  },
  requiresConfirmation: false,
})
export class VFSFileSearchTool {
  constructor(private readonly vfs: VFSService) {}

  async execute(request: ToolCallRequest): Promise<{ files: string[]; total: number }> {
    const sessionId = request.vfsSessionId ?? request.sessionId;
    const pattern = request.args['pattern'] as string;
    const maxResults = (request.args['maxResults'] as number) ?? 100;

    const listing = this.vfs.listFiles(sessionId);
    const globRe = globToRegex(pattern);

    const matched = listing.files
      .filter((f) => globRe.test(f.path))
      .slice(0, maxResults)
      .map((f) => f.path);

    return { files: matched, total: matched.length };
  }
}
