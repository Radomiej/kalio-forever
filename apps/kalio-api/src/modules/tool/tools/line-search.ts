import { createContext, Script, type Context } from 'node:vm';
import { escapeRegex } from './search.utils';

const FILE_LIMIT_MS = 500;
const SEARCH_LIMIT_MS = 5_000;
const PAUSE_EVERY_MS = 25;

// A regular expression cannot be interrupted in normal code; run through `vm` it obeys a time limit.
const FIND_LINES = new Script(`{
  const pattern = new RegExp(source, 'i');
  const lines = content.split('\\n');
  const found = [];
  for (let i = 0; i < lines.length && found.length < limit; i++) {
    if (pattern.test(lines[i])) found.push([i + 1, lines[i].slice(0, 300)]);
  }
  JSON.stringify(found);
}`);

export interface SearchLimits {
  skippedFiles?: string[];
  note?: string;
}

/** Searches files for one pattern without freezing the app: slow files are skipped and reported, and other work gets its turn. */
export class LineSearch {
  private readonly context: Context = createContext(Object.create(null) as Context);
  private readonly source: string;
  private readonly skipped: string[] = [];
  private readonly startedAt = performance.now();
  private pausedAt = performance.now();

  /** Throws a SyntaxError for an invalid pattern. */
  constructor(query: string, isRegexp: boolean, private readonly fileLimitMs = FILE_LIMIT_MS, private readonly searchLimitMs = SEARCH_LIMIT_MS) {
    this.source = isRegexp ? new RegExp(query, 'i').source : escapeRegex(query);
  }

  get outOfTime(): boolean {
    return performance.now() - this.startedAt > this.searchLimitMs;
  }

  async find(file: string, content: string, limit: number): Promise<Array<{ line: number; text: string }>> {
    if (performance.now() - this.pausedAt > PAUSE_EVERY_MS) {
      await new Promise<void>((resolve) => { setImmediate(resolve); });
      this.pausedAt = performance.now();
    }
    Object.assign(this.context, { source: this.source, content, limit });
    try {
      const found = JSON.parse(FIND_LINES.runInContext(this.context, { timeout: this.fileLimitMs }) as string) as Array<[number, string]>;
      return found.map(([line, text]) => ({ line, text }));
    } catch (error) {
      if ((error as { code?: unknown } | null)?.code !== 'ERR_SCRIPT_EXECUTION_TIMEOUT') throw error;
      this.skipped.push(file);
      return [];
    }
  }

  /** What the caller must tell about an incomplete search; empty for a complete one. */
  limits(): SearchLimits {
    if (!this.skipped.length && !this.outOfTime) return {};
    return {
      ...(this.skipped.length ? { skippedFiles: this.skipped.slice(0, 20) } : {}),
      note: `Incomplete search: ${this.outOfTime ? 'the time limit was reached' : `the pattern was too slow in ${this.skipped.length} file(s)`}. `
        + 'Use a simpler pattern, or narrow it with includePattern.',
    };
  }
}
