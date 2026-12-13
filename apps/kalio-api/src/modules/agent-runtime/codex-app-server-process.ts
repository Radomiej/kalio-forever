import { spawn } from 'node:child_process';
import { ServiceUnavailableException } from '@nestjs/common';
import type { CmdInvocationAuditService } from '../chat/cmd-invocation-audit.service';

export interface CodexConfiguredMcpServer {
  id: string;
  transport:
    | { type: 'stdio'; command: string }
    | { type: 'http'; url: string };
}

export function buildCodexSpawnSpec(
  command: string,
  args: string[],
  platform: NodeJS.Platform = process.platform,
  comSpec: string = process.env.ComSpec ?? 'cmd.exe',
): { command: string; args: string[]; windowsVerbatimArguments?: boolean } {
  if (platform === 'win32') {
    if (/[\0\r\n]/.test(command)) {
      throw new Error('Windows command paths cannot contain NUL or line breaks.');
    }
    if (/\.(?:cmd|bat)$/i.test(command)) {
      if (args.some(argument => /[\0\r\n]/.test(argument))) {
        throw new Error('Windows command shim arguments cannot contain NUL or line breaks.');
      }
      // Batch shims re-expand %*: quoting alone cannot safely preserve these combinations.
      if (args.some(argument => argument.includes('"') && /[&|<>^()%!]/.test(argument))) {
        throw new Error('Windows command shim arguments cannot combine quotes with shell metacharacters.');
      }
    }
  }
  if (platform !== 'win32' || !/\.(?:cmd|bat)$/i.test(command)) {
    return { command, args };
  }

  // /s strips the first and last quote of the /c string, so wrap the whole line; otherwise a quoted
  // command path (spaces) followed by a quoted last argument loses its quoting.
  return {
    command: comSpec,
    args: ['/d', '/s', '/c', `"${command.replace(CMD_META_CHARACTERS, '^$1')} ${args.map(quoteWindowsCmdArgument).join(' ')}"`],
    windowsVerbatimArguments: true,
  };
}

/**
 * A missing Codex CLI is an expected install state, not a server fault: report it as 503 with an actionable message
 * instead of letting the raw spawn ENOENT surface as an unhandled 500 with a stack trace.
 */
export function toCodexLaunchError(error: unknown, command: string): unknown {
  if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
    return new ServiceUnavailableException(`Codex CLI is not installed or not on PATH (${command}).`);
  }
  return error;
}

export async function spawnCodexAppServerProcess(
  spawnSpec: ReturnType<typeof buildCodexSpawnSpec>,
  env: NodeJS.ProcessEnv,
  cmdAudit?: Pick<CmdInvocationAuditService, 'recordInvocation'>,
) {
  await cmdAudit?.recordInvocation({
    command: spawnSpec.command,
    source: 'codex.app-server',
    launcher: 'spawn',
  });
  return spawn(spawnSpec.command, spawnSpec.args, {
    stdio: ['pipe', 'pipe', 'pipe'],
    env,
    windowsHide: true,
    windowsVerbatimArguments: spawnSpec.windowsVerbatimArguments,
  });
}

export function buildCodexAppServerArgs(
  disabledFeatures: string[] = ['multi_agent'],
  inheritConfiguredMcp = process.env['KALIO_CODEX_INHERIT_MCP']?.trim().toLowerCase() === 'true',
  disabledMcpServers: CodexConfiguredMcpServer[] = [],
): string[] {
  const mcpOverrides = inheritConfiguredMcp
    ? []
    : disabledMcpServers.flatMap((server) => ['-c', buildDisabledMcpOverride(server)]);
  return [
    'app-server',
    '--stdio',
    ...mcpOverrides,
    ...disabledFeatures.flatMap((feature) => ['--disable', feature]),
  ];
}

export async function listConfiguredCodexMcpServers(
  command: string,
  env: NodeJS.ProcessEnv,
  onSpawnAttempt?: (command: string) => Promise<void>,
): Promise<CodexConfiguredMcpServer[]> {
  const spawnSpec = buildCodexSpawnSpec(command, ['mcp', 'list', '--json']);
  await onSpawnAttempt?.(spawnSpec.command);
  return new Promise((resolve, reject) => {
    const child = spawn(spawnSpec.command, spawnSpec.args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      env,
      windowsHide: true,
      windowsVerbatimArguments: spawnSpec.windowsVerbatimArguments,
    });
    let stdout = '';
    child.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString(); });
    child.once('error', reject);
    child.once('close', (code) => {
      if (code !== 0) {
        reject(new Error(`Unable to inspect Codex MCP configuration (exit ${code ?? 'null'}).`));
        return;
      }
      try {
        resolve(parseConfiguredCodexMcpServers(stdout));
      } catch (error: unknown) {
        reject(error);
      }
    });
  });
}

export function parseConfiguredCodexMcpServers(output: string): CodexConfiguredMcpServer[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(output);
  } catch {
    throw new Error('Codex MCP configuration output was not valid JSON.');
  }

  if (!Array.isArray(parsed)) {
    throw new Error('Codex MCP configuration output was not an array.');
  }

  const servers: CodexConfiguredMcpServer[] = [];
  for (const entry of parsed) {
    if (!isRecord(entry) || entry['enabled'] !== true) continue;
    const id = readNonEmptyString(entry['name']);
    if (!id) throw new Error('An enabled Codex MCP server had no valid name.');

    const transport = entry['transport'];
    if (isRecord(transport)) {
      const command = readNonEmptyString(transport['command']);
      if (command) {
        servers.push({ id, transport: { type: 'stdio', command } });
        continue;
      }

      const url = readNonEmptyString(transport['url']);
      if (url) {
        servers.push({ id, transport: { type: 'http', url } });
        continue;
      }
    }

    throw new Error(`Codex MCP server ${JSON.stringify(id)} has no supported transport identity.`);
  }

  return servers;
}

function buildDisabledMcpOverride(server: CodexConfiguredMcpServer): string {
  // Codex splits CLI key paths on dots; TOML quoting here creates a different literal key.
  if (!/^[A-Za-z0-9_-]+$/.test(server.id)) {
    throw new Error('Codex MCP isolation cannot safely disable a server with a non-addressable ID.');
  }
  // Overrides replace this table, so retain its transport identity for schema validation.
  const identity = server.transport.type === 'stdio'
    ? `command=${JSON.stringify(server.transport.command)}`
    : `url=${JSON.stringify(server.transport.url)}`;
  return `mcp_servers.${server.id}={${identity},enabled=false}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readNonEmptyString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

const CMD_META_CHARACTERS = /([()\][%!^"`<>&|;, *?])/g;

function quoteWindowsCmdArgument(value: string): string {
  // Preserve Windows argv quoting through both CMD and the shim's %* expansion.
  const quoted = `"${value.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1')}"`;
  return quoted.replace(CMD_META_CHARACTERS, '^$1').replace(CMD_META_CHARACTERS, '^$1');
}
