import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  mkdirSync,
  writeFileSync,
  readFileSync,
  readdirSync,
  statSync,
  existsSync,
  realpathSync,
  unlinkSync,
  createReadStream,
} from 'node:fs';
import { join, resolve, normalize, basename, extname, sep, relative, isAbsolute } from 'node:path';
import type { Readable } from 'node:stream';
import archiver from 'archiver';
import { eq } from 'drizzle-orm';
import type { VFSWriteRequest, VFSReadResult, VFSListResult, VFSFile } from '@kalio/types';
import { assertSandboxPath } from './session-sandbox-path';
import { shouldSkipTraversalDirectory } from '../../common/utils/traversal-exclusions.util';
import { DrizzleService } from '../../database/drizzle.service';
import { sessions } from '../../database/schema';
import { injectRaAppResizeBridge } from './raapp-preview-bridge';
import { VIDEO_MIME_TYPES } from '../../common/utils/video-files.util';

const PATH_TRAVERSAL_ERROR = 'PATH_TRAVERSAL_DENIED';

const MIME_TYPES: Record<string, string> = {
  '.css': 'text/css; charset=utf-8',
  '.gif': 'image/gif',
  '.htm': 'text/html; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.otf': 'font/otf',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
  '.wasm': 'application/wasm',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  ...VIDEO_MIME_TYPES,
};

export interface VFSCopySessionFilesRequest {
  fromSessionId: string;
  toSessionId: string;
  targetPrefix: string;
  filePaths?: string[];
}

export interface VFSCopiedFile {
  fromPath: string;
  toPath: string;
  sizeBytes: number;
}

export interface VFSServedFile {
  content?: Buffer;
  stream?: Readable;
  mimeType: string;
}

@Injectable()
export class VFSService {
  private readonly logger = new Logger(VFSService.name);
  private readonly workspaceRoot: string;

  constructor(
    private readonly config: ConfigService,
    private readonly drizzle: DrizzleService,
  ) {
    this.workspaceRoot = this.config.get<string>('WORKSPACE_ROOT', './data/workspaces');
    mkdirSync(this.workspaceRoot, { recursive: true });
  }

  async touchSession(sessionId: string): Promise<void> {
    await this.drizzle.db
      .update(sessions)
      .set({ updatedAt: new Date() })
      .where(eq(sessions.id, sessionId));
  }

  /** Backend-owned cwd, created only when the durable session starts work. */
  async prepareSessionSandbox(sessionId: string): Promise<void> {
    const [session] = await this.drizzle.db.select().from(sessions).where(eq(sessions.id, sessionId)).limit(1);
    if (!session) throw new Error('SESSION_NOT_FOUND');
    if (session.projectId && session.projectId !== 'system:none') return;
    const cwd = this.ensureSessionSandbox(sessionId);
    const context = session.runtimeContext;
    if (context?.architectureContext?.['executionCwd'] === cwd
      && context.architectureContext['projectPath'] === undefined) return;
    const architectureContext = { ...context?.architectureContext, executionCwd: cwd };
    delete architectureContext['projectPath'];
    await this.drizzle.db.update(sessions).set({
      runtimeContext: { ...(context ?? { runtimeKind: 'chat' as const }), architectureContext },
    }).where(eq(sessions.id, sessionId));
  }

  ensureSessionSandbox(sessionId: string): string {
    const root = resolve(this.workspaceRoot);
    const dir = assertSandboxPath(root, this.sessionDir(sessionId));
    if (relative(realpathSync(root), dir) !== join('sessions', sessionId, 'files')) {
      throw new Error('ACCESS_DENIED: session sandbox root is redirected');
    }
    mkdirSync(dir, { recursive: true });
    return realpathSync(dir);
  }

  /** No-project access never consults or extends the global allowed-path registry. */
  async resolveFilesystemPath(sessionId: string, path: string): Promise<{ path: string; sandboxRoot?: string }> {
    const [session] = await this.drizzle.db.select().from(sessions).where(eq(sessions.id, sessionId)).limit(1);
    if (!session) throw new Error('SESSION_NOT_FOUND');
    if (session.projectId && session.projectId !== 'system:none') {
      const context = session.runtimeContext?.architectureContext;
      const cwd = context?.['executionCwd'] ?? context?.['projectPath'];
      return { path: typeof cwd === 'string' && cwd.trim() ? resolve(cwd, path) : resolve(path) };
    }
    const sandboxRoot = this.ensureSessionSandbox(sessionId);
    return { path: assertSandboxPath(sandboxRoot, resolve(sandboxRoot, path.replace(/\\/g, '/'))), sandboxRoot };
  }

  assertSandboxPath(root: string, path: string): string {
    return assertSandboxPath(root, path);
  }

  writeFile(req: VFSWriteRequest): void {
    const safePath = this.resolveSafe(req.sessionId, req.filePath);
    mkdirSync(resolve(safePath, '..'), { recursive: true });
    writeFileSync(safePath, req.content, 'utf8');
    this.logger.debug(`VFS write: ${safePath}`);
  }

  /** Read-only validation of the persisted project boundary, including junctions. */
  assertProjectExecutionCwd(projectPath: string, executionCwd: string): { projectRoot: string; cwd: string } {
    if (!isAbsolute(projectPath) || !isAbsolute(executionCwd)) throw new Error('Project execution scope requires absolute paths.');
    const projectRoot = realpathSync(projectPath);
    const cwd = realpathSync(executionCwd);
    if (!statSync(projectRoot).isDirectory() || !statSync(cwd).isDirectory()) throw new Error('Project execution scope requires an existing directory.');
    const offset = relative(projectRoot, cwd);
    if (offset === '..' || offset.startsWith(`..${sep}`) || isAbsolute(offset)) throw new Error('Execution cwd is outside the registered project scope.');
    return { projectRoot, cwd };
  }

  /**
   * Write raw bytes to the session sandbox. Same path-traversal guard as
   * `writeFile`, but accepts a Buffer so binary uploads (images, etc.)
   * keep their original encoding.
   */
  writeBinary(sessionId: string, filePath: string, buffer: Buffer): void {
    const safePath = this.resolveSafe(sessionId, filePath);
    mkdirSync(resolve(safePath, '..'), { recursive: true });
    writeFileSync(safePath, buffer);
    this.logger.debug(`VFS writeBinary: ${safePath} (${buffer.length} bytes)`);
  }

  /**
   * Read raw bytes from the session sandbox.
   * Throws on missing file. Used by ImageHydratorService to assemble
   * multimodal LLM payloads.
   */
  readBinary(sessionId: string, filePath: string): Buffer {
    const safePath = this.resolveSafe(sessionId, filePath);
    try {
      return readFileSync(safePath);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        const typedErr = new Error(`VFS_FILE_NOT_FOUND: ${filePath} not found in session ${sessionId}`);
        (typedErr as NodeJS.ErrnoException).code = 'VFS_FILE_NOT_FOUND';
        throw typedErr;
      }
      throw err;
    }
  }

  /** Size of a file in bytes, so callers can reject a large one before reading it. */
  fileSize(sessionId: string, filePath: string): number {
    const stats = statSync(this.resolveSafe(sessionId, filePath), { throwIfNoEntry: false });
    if (!stats?.isFile()) throw new Error(`VFS_FILE_NOT_FOUND: ${filePath} not found in session ${sessionId}`);
    return stats.size;
  }

  readFile(sessionId: string, filePath: string): VFSReadResult {
    const safePath = this.resolveSafe(sessionId, filePath);
    const content = readFileSync(safePath, 'utf8');
    return { sessionId, filePath, content };
  }

  downloadFile(sessionId: string, filePath: string): { stream: Readable; filename: string } {
    const safePath = this.resolveSafe(sessionId, filePath);
    const stream = createReadStream(safePath);
    return { stream, filename: basename(safePath) };
  }

  serveFile(sessionId: string, filePath: string): VFSServedFile {
    const mimeType = MIME_TYPES[extname(filePath).toLowerCase()] ?? 'application/octet-stream';
    const extension = extname(filePath).toLowerCase();

    if (extension === '.html' || extension === '.htm') {
      const html = this.readBinary(sessionId, filePath).toString('utf8');
      return {
        content: Buffer.from(injectRaAppResizeBridge(html), 'utf8'),
        mimeType,
      };
    }

    const safePath = this.resolveSafe(sessionId, filePath);
    return {
      stream: createReadStream(safePath),
      mimeType,
    };
  }

  archiveSession(sessionId: string): archiver.Archiver {
    const dir = this.sessionDir(sessionId);
    const archive = archiver('zip', { zlib: { level: 6 } });
    archive.on('error', (err) => {
      this.logger.error(`[VFSService] Archive error for session ${sessionId}`, err);
    });
    if (existsSync(dir)) {
      archive.directory(this.ensureSessionSandbox(sessionId), false);
    }
    archive.finalize();
    return archive;
  }

  deleteFile(sessionId: string, filePath: string): void {
    const safePath = this.resolveSafe(sessionId, filePath);
    unlinkSync(safePath);
    this.logger.debug(`VFS delete: ${safePath}`);
  }

  listFiles(sessionId: string): VFSListResult {
    const dir = this.sessionDir(sessionId);
    if (!existsSync(dir)) return { sessionId, files: [] };

    const safeDir = this.ensureSessionSandbox(sessionId);
    const files: VFSFile[] = this.walkDir(safeDir, safeDir, sessionId);
    return { sessionId, files };
  }

  copySessionFiles(req: VFSCopySessionFilesRequest): VFSCopiedFile[] {
    const targetPrefix = this.normalizeRelativePath(req.targetPrefix);
    const sourcePaths = req.filePaths?.length
      ? req.filePaths.map((filePath) => this.normalizeRelativePath(filePath))
      : this.listFiles(req.fromSessionId).files.map((file) => file.path);

    const copied: VFSCopiedFile[] = [];
    for (const fromPath of sourcePaths) {
      let buffer: Buffer;
      try {
        buffer = this.readBinary(req.fromSessionId, fromPath);
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        if (code === 'VFS_FILE_NOT_FOUND' || code === 'ENOENT') {
          const error = err instanceof Error ? err : new Error(String(err));
          this.logger.warn(
            `[VFSService] Skipping missing file during copy from ${req.fromSessionId}: ${fromPath} (${error.message})`,
          );
          continue;
        }
        throw err;
      }
      const toPath = `${targetPrefix}/${fromPath}`;
      this.writeBinary(req.toSessionId, toPath, buffer);
      copied.push({ fromPath, toPath, sizeBytes: buffer.length });
    }
    return copied;
  }

  private walkDir(baseDir: string, currentDir: string, sessionId: string): VFSFile[] {
    const result: VFSFile[] = [];
    const entries = readdirSync(currentDir);
    for (const entry of entries) {
      if (shouldSkipTraversalDirectory(entry)) {
        continue;
      }
      const fullPath = join(currentDir, entry);
      assertSandboxPath(baseDir, fullPath);
      const stat = statSync(fullPath);
      if (stat.isDirectory()) {
        result.push(...this.walkDir(baseDir, fullPath, sessionId));
      } else {
        result.push({
          sessionId,
          path: fullPath.slice(baseDir.length + 1).replace(/\\/g, '/'),
          sizeBytes: stat.size,
          updatedAt: stat.mtimeMs,
        });
      }
    }
    return result;
  }

  private sessionDir(sessionId: string): string {
    if (!/^[A-Za-z0-9_-]+$/.test(sessionId)) throw new Error('ACCESS_DENIED: invalid session id');
    return join(this.workspaceRoot, 'sessions', sessionId, 'files');
  }

  private normalizeRelativePath(filePath: string): string {
    let decodedPath: string;
    try {
      decodedPath = decodeURIComponent(filePath);
    } catch {
      decodedPath = filePath;
    }
    const normalized = normalize(decodedPath).replace(/\\/g, '/').replace(/^\/+/, '');
    if (!normalized || normalized === '.' || normalized.split('/').some((part) => part === '..')) {
      const err = new Error(`${PATH_TRAVERSAL_ERROR}: "${filePath}" escapes conversation sandbox`);
      (err as NodeJS.ErrnoException).code = PATH_TRAVERSAL_ERROR;
      throw err;
    }
    return normalized;
  }

  private resolveSafe(sessionId: string, filePath: string): string {
    const base = this.sessionDir(sessionId);
    // Decode URL-encoded characters to catch encoded traversal attempts like ..%2f
    let decodedPath: string;
    try {
      decodedPath = decodeURIComponent(filePath);
    } catch {
      decodedPath = filePath;
    }

    // Treat "\" as a separator on POSIX too, blocking Windows-style traversal payloads.
    const canonical = decodedPath.replace(/\\/g, '/');

    // Reject absolute paths (POSIX, UNC, and Windows drive-letter) before any stripping.
    if (canonical.startsWith('/') || canonical.startsWith('//') || /^[a-zA-Z]:\//.test(canonical)) {
      const err = new Error(`${PATH_TRAVERSAL_ERROR}: "${filePath}" escapes conversation sandbox`);
      (err as NodeJS.ErrnoException).code = PATH_TRAVERSAL_ERROR;
      throw err;
    }

    // Normalize using POSIX semantics so "/" is the only separator we reason about.
    const normalized = normalize(canonical).replace(/\\/g, '/');

    // Reject any segment that is ".." after normalization.
    if (!normalized || normalized === '.' || normalized.split('/').some((p) => p === '..')) {
      const err = new Error(`${PATH_TRAVERSAL_ERROR}: "${filePath}" escapes conversation sandbox`);
      (err as NodeJS.ErrnoException).code = PATH_TRAVERSAL_ERROR;
      throw err;
    }

    const resolved = resolve(base, normalized);
    const baseResolved = resolve(base);

    if (!resolved.startsWith(baseResolved + sep) && resolved !== baseResolved) {
      const err = new Error(`${PATH_TRAVERSAL_ERROR}: "${filePath}" escapes conversation sandbox`);
      (err as NodeJS.ErrnoException).code = PATH_TRAVERSAL_ERROR;
      throw err;
    }
    return assertSandboxPath(this.ensureSessionSandbox(sessionId), resolved);
  }
}
