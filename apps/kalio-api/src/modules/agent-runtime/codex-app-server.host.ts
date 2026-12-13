import { Injectable, Logger, OnModuleDestroy, Optional } from '@nestjs/common';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { createInterface } from 'node:readline';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { nanoid } from 'nanoid';
import { sendCodexAppServerRequest } from './codex-app-server-request';
import { CodexMcpPolicyService } from './codex-mcp-policy.service';
import { CmdInvocationAuditService } from '../chat/cmd-invocation-audit.service';
import {
  buildCodexAppServerArgs,
  buildCodexSpawnSpec,
  listConfiguredCodexMcpServers,
  toCodexLaunchError,
  spawnCodexAppServerProcess,
} from './codex-app-server-process';

interface JsonRpcMessage {
  id?: string | number;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: { code?: number; message?: string; data?: unknown };
}

export interface CodexServerRequest {
  id: string | number;
  method: string;
  params: unknown;
}

export interface CodexServerNotification {
  method: string;
  params: unknown;
}

export type CodexAppServerConnectionCloseReason = 'exit' | 'error' | 'closed';

export interface CodexAppServerConnectionClosedEvent {
  reason: CodexAppServerConnectionCloseReason;
}

export type CodexAppServerLifecycleEvent = {
  authProfileId: string;
  processEpoch: string;
  reason: CodexAppServerConnectionCloseReason | 'reset';
};

export interface CodexAppServerConnection {
  readonly processEpoch: string;
  isClosed?(): boolean;
  request(method: string, params: unknown, options?: { signal?: AbortSignal }): Promise<unknown>;
  notify(method: string, params?: unknown): void;
  respond(id: string | number, result: unknown): void;
  onRequest(listener: (request: CodexServerRequest) => void | Promise<void>): () => void;
  onNotification(listener: (notification: CodexServerNotification) => void): () => void;
  onClosed?(listener: (event: CodexAppServerConnectionClosedEvent) => void): () => void;
  close(): Promise<void>;
}

export type CodexAppServerConnectionFactory = (
  logger: Logger,
  options: { command?: string; disabledFeatures?: string[]; env?: NodeJS.ProcessEnv; inheritConfiguredMcp?: boolean },
) => Promise<CodexAppServerConnection>;

export type CodexAppServerConnectionStatus = 'offline' | 'starting' | 'online' | 'error';

export interface CodexAppServerHostStatus {
  authProfileId: string;
  status: CodexAppServerConnectionStatus;
  connected: boolean;
  openSessionCount: number;
  processEpoch?: string;
  lastError?: string;
}

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
}

/**
 * Small JSON-RPC router shared by the real stdio connection and protocol tests.
 * App Server uses newline-delimited JSON; no shell/process tool is used here.
 */
export class CodexAppServerProtocolRouter {
  private readonly pending = new Map<string, PendingRequest>();
  private readonly requestListeners = new Set<(request: CodexServerRequest) => void | Promise<void>>();
  private readonly notificationListeners = new Set<(notification: CodexServerNotification) => void>();

  registerPending(id: string, pending: PendingRequest): void {
    this.pending.set(id, pending);
  }

  removePending(id: string): void {
    this.pending.delete(id);
  }

  onRequest(listener: (request: CodexServerRequest) => void | Promise<void>): () => void {
    this.requestListeners.add(listener);
    return () => this.requestListeners.delete(listener);
  }

  onNotification(listener: (notification: CodexServerNotification) => void): () => void {
    this.notificationListeners.add(listener);
    return () => this.notificationListeners.delete(listener);
  }

  handle(message: JsonRpcMessage): void {
    if (message.id !== undefined && message.method) {
      const request: CodexServerRequest = {
        id: message.id,
        method: message.method,
        params: message.params,
      };
      for (const listener of this.requestListeners) {
        void listener(request);
      }
      return;
    }

    if (message.id !== undefined) {
      const pending = this.pending.get(String(message.id));
      if (!pending) return;
      this.pending.delete(String(message.id));
      if (message.error) {
        pending.reject(new Error(message.error.message ?? `Codex App Server error ${message.error.code ?? 'unknown'}`));
      } else {
        pending.resolve(message.result);
      }
      return;
    }

    if (message.method) {
      const notification = { method: message.method, params: message.params };
      for (const listener of this.notificationListeners) listener(notification);
    }
  }

  rejectAll(error: Error): void {
    for (const pending of this.pending.values()) pending.reject(error);
    this.pending.clear();
  }
}

class StdioCodexAppServerConnection implements CodexAppServerConnection {
  readonly processEpoch = nanoid();
  private readonly router = new CodexAppServerProtocolRouter();
  private readonly closeListeners = new Set<(event: CodexAppServerConnectionClosedEvent) => void>();
  private nextRequestId = 1;
  private closed = false;
  private closeNotified = false;

  private constructor(
    private readonly child: ChildProcessWithoutNullStreams,
    private readonly logger: Logger,
  ) {
    const lines = createInterface({ input: child.stdout });
    lines.on('line', (line) => this.handleLine(line));
    child.stderr.on('data', (chunk: Buffer) => {
      const text = chunk.toString().trim();
      if (text) logger.debug(`Codex App Server stderr: ${text}`);
    });
    child.once('exit', (code, signal) => {
      this.closed = true;
      this.router.rejectAll(new Error(`Codex App Server exited (${code ?? 'null'}/${signal ?? 'none'}).`));
      this.notifyClosed({ reason: 'exit' });
    });
    child.once('error', (error) => {
      this.closed = true;
      this.router.rejectAll(error);
      this.notifyClosed({ reason: 'error' });
    });
  }

  static async start(
    logger: Logger,
    options: { command?: string; disabledFeatures?: string[]; env?: NodeJS.ProcessEnv; inheritConfiguredMcp?: boolean } = {},
    cmdAudit?: CmdInvocationAuditService,
  ): Promise<StdioCodexAppServerConnection> {
    const command = options.command ?? (process.platform === 'win32' ? 'codex.cmd' : 'codex');
    return StdioCodexAppServerConnection.launch(logger, command, options, cmdAudit)
      .catch((error: unknown) => { throw toCodexLaunchError(error, command); });
  }

  private static async launch(
    logger: Logger, command: string, options: { disabledFeatures?: string[]; env?: NodeJS.ProcessEnv; inheritConfiguredMcp?: boolean },
    cmdAudit?: CmdInvocationAuditService,
  ): Promise<StdioCodexAppServerConnection> {
    const env = { ...process.env, ...options.env };
    const inheritConfiguredMcp = options.inheritConfiguredMcp
      ?? env['KALIO_CODEX_INHERIT_MCP']?.trim().toLowerCase() === 'true';
    const disabledMcpServers = inheritConfiguredMcp ? [] : await listConfiguredCodexMcpServers(
      command,
      env,
      (spawnCommand) => cmdAudit?.recordInvocation({
        command: spawnCommand,
        source: 'codex.mcp-config',
        launcher: 'spawn',
      }) ?? Promise.resolve(),
    );
    const disabledFeatures = options.disabledFeatures ?? ['multi_agent', 'plugins'];
    const args = buildCodexAppServerArgs(disabledFeatures, inheritConfiguredMcp, disabledMcpServers);
    const spawnSpec = buildCodexSpawnSpec(command, args);
    const child = await spawnCodexAppServerProcess(spawnSpec, env, cmdAudit);
    const connection = new StdioCodexAppServerConnection(child, logger);
    await connection.request('initialize', {
      clientInfo: { name: 'kalio', title: 'Kalio', version: '0.1.0' },
      capabilities: {
        experimentalApi: true,
        requestAttestation: false,
        optOutNotificationMethods: ['rawResponse/completed', 'rawResponseItem/completed'],
      },
    });
    connection.notify('initialized');
    return connection;
  }

  request(method: string, params: unknown, options?: { signal?: AbortSignal }): Promise<unknown> {
    if (this.closed) return Promise.reject(new Error('Codex App Server connection is closed.'));
    return sendCodexAppServerRequest(
      this.router, String(this.nextRequestId++), method, params,
      (message, callback) => this.child.stdin.write(message, callback), options?.signal,
    );
  }

  notify(method: string, params?: unknown): void {
    if (this.closed) return;
    this.child.stdin.write(`${JSON.stringify({ method, ...(params === undefined ? {} : { params }) })}\n`);
  }

  respond(id: string | number, result: unknown): void {
    if (this.closed) return;
    this.child.stdin.write(`${JSON.stringify({ id, result })}\n`);
  }

  onRequest(listener: (request: CodexServerRequest) => void | Promise<void>): () => void {
    return this.router.onRequest(listener);
  }

  onNotification(listener: (notification: CodexServerNotification) => void): () => void {
    return this.router.onNotification(listener);
  }

  onClosed(listener: (event: CodexAppServerConnectionClosedEvent) => void): () => void {
    this.closeListeners.add(listener);
    return () => this.closeListeners.delete(listener);
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.router.rejectAll(new Error('Codex App Server connection closed.'));
    this.notifyClosed({ reason: 'closed' });
    this.child.kill();
  }

  isClosed(): boolean {
    return this.closed;
  }

  private handleLine(line: string): void {
    const trimmed = line.trim();
    if (!trimmed) return;
    try {
      this.router.handle(JSON.parse(trimmed) as JsonRpcMessage);
    } catch (error) {
      this.logger.warn(`Ignoring malformed Codex App Server message: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private notifyClosed(event: CodexAppServerConnectionClosedEvent): void {
    if (this.closeNotified) return;
    this.closeNotified = true;
    for (const listener of this.closeListeners) listener(event);
  }
}

@Injectable()
export class CodexAppServerHost implements OnModuleDestroy {
  private readonly logger = new Logger(CodexAppServerHost.name);
  private readonly connections = new Map<string, Promise<CodexAppServerConnection>>();
  private readonly resolvedConnections = new Map<string, CodexAppServerConnection>();
  private readonly connectionStates = new Map<string, { status: CodexAppServerConnectionStatus; lastError?: string }>();
  /**
   * Monotonic per-profile generation used to discard a process that finishes
   * starting after reset/close has already invalidated it.
   */
  private readonly connectionGenerations = new Map<string, number>();
  private readonly threadIds = new Map<string, Set<string>>();
  private readonly lifecycleListeners = new Set<(event: CodexAppServerLifecycleEvent) => void>();
  private readonly connectionCloseUnsubs = new Map<string, () => void>();
  private readonly notifiedProcessEpochs = new Set<string>();
  private readonly connectionFactory: CodexAppServerConnectionFactory;

  constructor(
    @Optional() private readonly codexMcpPolicy?: CodexMcpPolicyService,
    @Optional() connectionFactory?: CodexAppServerConnectionFactory,
    @Optional() private readonly cmdAudit?: CmdInvocationAuditService,
  ) {
    this.connectionFactory = connectionFactory
      ?? ((logger, options) => StdioCodexAppServerConnection.start(logger, options, this.cmdAudit));
  }

  onConnectionLost(listener: (event: CodexAppServerLifecycleEvent) => void): () => void {
    this.lifecycleListeners.add(listener);
    return () => this.lifecycleListeners.delete(listener);
  }

  getStatus(authProfileId: string): CodexAppServerHostStatus {
    const connection = this.resolvedConnections.get(authProfileId);
    const state = this.connectionStates.get(authProfileId) ?? { status: 'offline' as const };
    const closed = connection?.isClosed?.() ?? false;
    const status = closed ? 'error' : state.status;
    return {
      authProfileId,
      status,
      connected: status === 'online' && !closed,
      openSessionCount: this.threadIds.get(authProfileId)?.size ?? 0,
      ...(connection && !closed ? { processEpoch: connection.processEpoch } : {}),
      ...(state.lastError ? { lastError: state.lastError } : closed ? { lastError: 'Codex App Server process is closed.' } : {}),
    };
  }

  registerThread(authProfileId: string, threadId: string): void {
    const threads = this.threadIds.get(authProfileId) ?? new Set<string>();
    threads.add(threadId);
    this.threadIds.set(authProfileId, threads);
  }

  unregisterThread(authProfileId: string, threadId: string): void {
    const threads = this.threadIds.get(authProfileId);
    if (!threads) return;
    threads.delete(threadId);
    if (threads.size === 0) this.threadIds.delete(authProfileId);
  }

  async reset(authProfileId: string): Promise<void> {
    const resetGeneration = this.advanceGeneration(authProfileId);
    const currentConnection = this.resolvedConnections.get(authProfileId);
    if (currentConnection) {
      this.notifyConnectionLost(authProfileId, currentConnection, 'reset');
    }
    this.detachConnection(authProfileId);
    const connectionPromise = this.connections.get(authProfileId);
    this.connections.delete(authProfileId);
    this.resolvedConnections.delete(authProfileId);
    this.threadIds.delete(authProfileId);
    this.connectionStates.set(authProfileId, { status: 'offline' });
    if (!connectionPromise) return;

    try {
      const connection = await connectionPromise;
      // A new connection may have been requested while the old process was
      // still resolving. Do not let this reset notify or mutate that process.
      if (!currentConnection && this.connectionGenerations.get(authProfileId) === resetGeneration) {
        this.notifyConnectionLost(authProfileId, connection, 'reset');
      }
      await connection.close();
    } catch (error) {
      this.logger.warn(`Codex App Server reset failed for ${authProfileId}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  async getConnection(authProfileId: string, permissionProfile: string): Promise<CodexAppServerConnection> {
    // Sandbox/approval settings are scoped to a Codex thread or turn. Keep one
    // long-lived App Server per auth/trust profile instead of one process per mode.
    void permissionProfile;
    const key = authProfileId;
    const existing = this.connections.get(key);
    if (existing) {
      const existingGeneration = this.connectionGenerations.get(key) ?? 0;
      const connection = await existing;
      if (this.connections.get(key) !== existing || this.connectionGenerations.get(key) !== existingGeneration) {
        throw new Error('Codex App Server connection was reset while starting.');
      }
      if (!connection.isClosed?.()) return connection;
      this.detachConnection(key);
      this.connections.delete(key);
      this.resolvedConnections.delete(key);
    }
    const generation = this.advanceGeneration(key);
    this.connectionStates.set(key, { status: 'starting' });
    // Reserve the profile synchronously before policy lookup can yield.
    const connection = Promise.resolve().then(async () => {
      const mcpPolicy = await this.codexMcpPolicy?.get(authProfileId);
      if (this.connectionGenerations.get(key) !== generation) {
        throw new Error('Codex App Server connection was reset while starting.');
      }
      return this.connectionFactory(this.logger, {
        env: codexAuthEnvironment(authProfileId),
        inheritConfiguredMcp: mcpPolicy?.inheritConfiguredMcp,
      });
    });
    this.connections.set(key, connection);
    try {
      const resolved = await connection;
      if (this.connections.get(key) !== connection || this.connectionGenerations.get(key) !== generation) {
        throw new Error('Codex App Server connection was reset while starting.');
      }
      this.resolvedConnections.set(key, resolved);
      this.attachConnection(key, resolved);
      this.connectionStates.set(key, { status: 'online' });
      return resolved;
    } catch (error) {
      if (this.connections.get(key) === connection && this.connectionGenerations.get(key) === generation) {
        this.detachConnection(key);
        this.connections.delete(key);
        this.resolvedConnections.delete(key);
        this.connectionStates.set(key, {
          status: 'error',
          lastError: error instanceof Error ? error.message : String(error),
        });
      }
      throw error;
    }
  }

  async login(authProfileId: string, loginType: 'chatgpt' | 'chatgptDeviceCode' = 'chatgptDeviceCode'): Promise<unknown> {
    const connection = await this.getConnection(authProfileId, 'login');
    return connection.request('account/login/start', { type: loginType });
  }

  async close(): Promise<void> {
    for (const authProfileId of new Set([...this.connections.keys(), ...this.connectionStates.keys()])) {
      this.advanceGeneration(authProfileId);
    }
    for (const [authProfileId, connection] of this.resolvedConnections) {
      this.notifyConnectionLost(authProfileId, connection, 'closed');
    }
    for (const unsubscribe of this.connectionCloseUnsubs.values()) unsubscribe();
    this.connectionCloseUnsubs.clear();
    const connections = [...this.connections.values()];
    this.connections.clear();
    this.resolvedConnections.clear();
    this.threadIds.clear();
    this.connectionStates.clear();
    await Promise.all((await Promise.all(connections)).map((connection) => connection.close()));
  }

  async onModuleDestroy(): Promise<void> {
    await this.close();
  }

  private attachConnection(authProfileId: string, connection: CodexAppServerConnection): void {
    this.detachConnection(authProfileId);
    const unsubscribe = connection.onClosed?.(({ reason }) => {
      this.notifyConnectionLost(authProfileId, connection, reason);
    });
    if (unsubscribe) this.connectionCloseUnsubs.set(authProfileId, unsubscribe);
  }

  private detachConnection(authProfileId: string): void {
    this.connectionCloseUnsubs.get(authProfileId)?.();
    this.connectionCloseUnsubs.delete(authProfileId);
  }

  private notifyConnectionLost(
    authProfileId: string,
    connection: CodexAppServerConnection,
    reason: CodexAppServerLifecycleEvent['reason'],
  ): void {
    const activeConnection = this.resolvedConnections.get(authProfileId);
    if (activeConnection && activeConnection.processEpoch !== connection.processEpoch) return;
    if (this.notifiedProcessEpochs.has(connection.processEpoch)) return;
    this.notifiedProcessEpochs.add(connection.processEpoch);
    this.threadIds.delete(authProfileId);
    this.connectionStates.set(authProfileId, reason === 'reset' || reason === 'closed'
      ? { status: 'offline' }
      : { status: 'error', lastError: `Codex App Server connection ${reason}.` });
    const event: CodexAppServerLifecycleEvent = {
      authProfileId,
      processEpoch: connection.processEpoch,
      reason,
    };
    for (const listener of this.lifecycleListeners) {
      try {
        listener(event);
      } catch (error) {
        this.logger.warn(`Codex App Server lifecycle listener failed: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }

  private advanceGeneration(authProfileId: string): number {
    const generation = (this.connectionGenerations.get(authProfileId) ?? 0) + 1;
    this.connectionGenerations.set(authProfileId, generation);
    return generation;
  }
}

function codexAuthEnvironment(authProfileId: string): NodeJS.ProcessEnv | undefined {
  if (authProfileId === 'chatgpt-default') return { CODEX_HOME: resolve(homedir(), '.codex') };
  const root = process.env['KALIO_CODEX_HOME_ROOT']?.trim()
    || resolve(homedir(), '.kalio', 'codex-auth');
  const safeProfileId = authProfileId.replace(/[^A-Za-z0-9_-]/g, '_');
  return { CODEX_HOME: resolve(root, safeProfileId) };
}
