import { randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { chmod, mkdir, readFile, rename, rm, stat } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { createGunzip } from 'node:zlib';

const requireFromRuntime = createRequire(__filename);
const defaultCacheRoot = join(tmpdir(), 'kalio-claude-agent-sdk-linux-x64');
let executablePromise: Promise<string | undefined> | undefined;

/**
 * Finds the `claude` binary Kalio talks to. Order:
 * 1. KALIO_CLAUDE_EXECUTABLE / CLAUDE_CODE_EXECUTABLE
 * 2. a `claude` already installed on PATH (the normal case - the runtime package does not ship the ~300 MB native binary)
 * 3. the bundled Linux binary, when a build opted in with KALIO_BUNDLE_CLAUDE_BINARY=1
 * Failures are not cached, so installing Claude Code later works without restarting Kalio.
 */
export function resolveClaudeAgentSdkExecutable(): Promise<string | undefined> {
  executablePromise ??= findClaudeExecutable().then(
    (path) => {
      if (path === undefined) executablePromise = undefined;
      return path;
    },
    (error: unknown) => {
      executablePromise = undefined;
      throw error;
    },
  );
  return executablePromise;
}

async function findClaudeExecutable(): Promise<string | undefined> {
  const installed = await findInstalledClaude();
  if (installed) return installed;
  if (process.platform === 'linux' && process.arch === 'x64') {
    const bundled = await resolveBundledLinuxExecutable();
    if (bundled) return bundled;
  }
  throw new Error(
    'Claude Code CLI not found. Install it (npm i -g @anthropic-ai/claude-code, then run `claude` once to log in) '
    + 'or set KALIO_CLAUDE_EXECUTABLE to its path.',
  );
}

export async function findInstalledClaude(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): Promise<string | undefined> {
  for (const override of [env['KALIO_CLAUDE_EXECUTABLE'], env['CLAUDE_CODE_EXECUTABLE']]) {
    const path = override?.trim();
    if (path && await isUsableFile(path)) return path;
  }
  const names = platform === 'win32' ? ['claude.exe'] : ['claude'];
  const pathEntries = (env['PATH'] ?? env['Path'] ?? '').split(platform === 'win32' ? ';' : ':').filter(Boolean);
  for (const directory of pathEntries) {
    for (const name of names) {
      const candidate = join(directory, name);
      if (await isUsableFile(candidate)) return candidate;
    }
  }
  return undefined;
}

async function resolveBundledLinuxExecutable(): Promise<string | undefined> {
  try {
    return await resolveLinuxClaudeAgentSdkExecutable();
  } catch (error) {
    if (errorCode(error) === 'MODULE_NOT_FOUND' || errorCode(error) === 'ENOENT') return undefined;
    throw error;
  }
}

export async function extractClaudeAgentSdkExecutable(
  packageDirectory: string,
  version: string,
  cacheRoot = defaultCacheRoot,
): Promise<string> {
  const normalizedVersion = version.trim();
  if (!normalizedVersion) {
    throw new Error('Claude Agent SDK package version is required for executable extraction.');
  }

  const targetDirectory = join(cacheRoot, encodeURIComponent(normalizedVersion));
  const executablePath = join(targetDirectory, 'claude');
  if (await isUsableFile(executablePath)) {
    return executablePath;
  }

  const compressedPath = join(packageDirectory, 'claude.gz');
  if (!await isUsableFile(compressedPath)) {
    throw new Error(`Compressed Claude Agent SDK executable is missing: ${compressedPath}`);
  }

  await mkdir(targetDirectory, { recursive: true, mode: 0o700 });
  const temporaryPath = join(targetDirectory, `.claude-${process.pid}-${randomUUID()}.tmp`);

  try {
    await pipeline(
      createReadStream(compressedPath),
      createGunzip(),
      createWriteStream(temporaryPath, { flags: 'wx', mode: 0o700 }),
    );
    await chmod(temporaryPath, 0o700);
    await rename(temporaryPath, executablePath);
    return executablePath;
  } catch (error) {
    await rm(temporaryPath, { force: true });
    throw error;
  }
}

async function resolveLinuxClaudeAgentSdkExecutable(): Promise<string> {
  const packageJsonPath = requireFromRuntime.resolve('@anthropic-ai/claude-agent-sdk-linux-x64/package.json');
  const packageDirectory = dirname(packageJsonPath);
  const executablePath = join(packageDirectory, 'claude');
  if (await isUsableFile(executablePath)) {
    return executablePath;
  }

  const packageJson = JSON.parse(await readFile(packageJsonPath, 'utf8')) as unknown;
  return extractClaudeAgentSdkExecutable(packageDirectory, readPackageVersion(packageJson));
}

async function isUsableFile(path: string): Promise<boolean> {
  try {
    const details = await stat(path);
    return details.isFile() && details.size > 0;
  } catch (error) {
    if (errorCode(error) === 'ENOENT') {
      return false;
    }
    throw error;
  }
}

function readPackageVersion(value: unknown): string {
  if (!isRecord(value) || typeof value['version'] !== 'string' || !value['version'].trim()) {
    throw new Error('Claude Agent SDK package version is missing.');
  }
  return value['version'].trim();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function errorCode(error: unknown): string | undefined {
  if (!isRecord(error) || typeof error['code'] !== 'string') {
    return undefined;
  }
  return error['code'];
}
