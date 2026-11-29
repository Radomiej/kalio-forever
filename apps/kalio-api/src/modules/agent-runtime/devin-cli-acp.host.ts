import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { spawn } from 'node:child_process';
import { Readable, Writable } from 'node:stream';
import { isAbsolute } from 'node:path';
import { nanoid } from 'nanoid';
import { createDevinCliConfig } from './devin-cli-config';
import { suppressInheritedDevinMcp } from './devin-cli-mcp-catalog';
import { createNdjsonFrameGuard, DevinCliAcpLifecycle } from './devin-cli-acp.lifecycle';
import { captureExecutionCurrent, guardedAcpRequest, runGuardedDevinPrompt, resolveDevinAcpIdleLimits, withAcpDeadline,
  type ActiveDevinTurn, type ExecutionCurrentCheck } from './devin-cli-acp.execution-guard';
import { assertDevinSessionModel, bindDevinSessionModel, DevinModelBindingError, devinAcpChildEnv } from './devin-cli-acp.model-selection';
import { resolveDevinCliPath } from './devin-cli-model-catalog.service';
import { DEFAULT_DEVIN_NATIVE_TOOLS_POLICY, DEVIN_NATIVE_TOOL_CATEGORIES, type DevinNativeToolsPolicy } from './devin-native-tools';
import { DevinCliProbeService, type DevinCliProbeStatus } from './devin-cli-probe.service';
import {
  client,
  methods,
  ndJsonStream,
  PROTOCOL_VERSION,
  type AgentCapabilities,
  type ClientConnection,
  type McpServer,
  type RequestPermissionRequest,
  type SessionNotification,
  type SessionConfigOption,
  type StopReason,
  type ToolCallContent,
} from '@agentclientprotocol/sdk';

export { parseDevinCliProbe } from './devin-cli-probe.service';
export type { DevinCliProbe, DevinCliProbeCommand, DevinCliProbeOutput } from './devin-cli-probe.service';

export interface DevinCliLaunchSpec {
  command: string;
  args: string[];
}

export interface DevinCliIntegrationStatus extends DevinCliProbeStatus {
  hostCount: number;
  hosts: Array<{ model: string; status: 'starting' | 'online' | 'error' | 'offline'; processEpoch?: string }>;
}

export interface DevinAcpSession {
  sessionId: string;
  cwd: string;
  processEpoch: string;
  resumed: boolean;
}

export interface DevinAcpPromptInput {
  images?: { type: 'image'; data: string; mimeType: string }[];
  signal?: AbortSignal;
  assertExecutionCurrent?: ExecutionCurrentCheck;
  onTurnStart?: () => (() => void) | void;
  onText: (text: string) => void;
  onThought: (text: string) => void;
  onToolActivity?: (activity: DevinAcpToolActivity) => void;
  onPermission: (request: RequestPermissionRequest) => Promise<'accept' | 'decline' | 'cancel'>;
}

export interface DevinAcpToolActivity {
  toolCallId: string;
  kind?: string | null;
  name?: string | null;
  title?: string | null;
  status?: string | null;
  rawInput?: unknown;
  rawOutput?: unknown;
  content?: ToolCallContent[] | null;
}

interface SessionState {
  configOptions?: SessionConfigOption[];
  cwd: string;
  processEpoch: string;
  mcpServers: McpServer[];
  tail: Promise<void>;
  active?: ActiveDevinTurn;
  /** The old session/prompt never settled after session/cancel; this ACP session must not be reused. */
  poisoned?: boolean;
}

interface DevinSessionWorkspace {
  cwd: string;
  additionalDirectories?: string[];
}

export function buildDevinCliLaunchSpec(model: string, executable = resolveDevinCliPath()): DevinCliLaunchSpec {
  const normalizedModel = model.trim();
  if (!normalizedModel) throw new Error('Devin CLI model is required.');
  return { command: executable, args: ['--model', normalizedModel, 'acp'] };
}

export class DevinAcpHost {
  private readonly earlyModelUpdates = new Map<string, SessionConfigOption[]>();
  private readonly logger = new Logger(DevinAcpHost.name);
  private readonly sessions = new Map<string, SessionState>();
  private lifecycle = new DevinCliAcpLifecycle();
  private get connection(): ClientConnection | undefined { return this.lifecycle.connection; }
  private set connection(value: ClientConnection | undefined) { this.lifecycle.connection = value; }
  private processEpoch?: string;
  private capabilities: AgentCapabilities = {};
  private status: 'starting' | 'online' | 'error' | 'offline' = 'offline';
  private starting?: Promise<void>;
  private closing = false;
  private closePromise?: Promise<void>;

  constructor(readonly model: string, readonly nativePolicy: DevinNativeToolsPolicy = { ...DEFAULT_DEVIN_NATIVE_TOOLS_POLICY }) {}

  getStatus(): { model: string; status: DevinAcpIntegrationStatus; processEpoch?: string } {
    return {
      model: this.model,
      status: this.status,
      ...(this.processEpoch ? { processEpoch: this.processEpoch } : {}),
    };
  }

  async ensureSession(cwd: string, externalThreadId?: string, mcpServers: McpServer[] = [], assertExecutionCurrent?: ExecutionCurrentCheck): Promise<DevinAcpSession> {
    const check = captureExecutionCurrent(assertExecutionCurrent); check?.();
    if (check && externalThreadId !== undefined) throw new Error('EXECUTION_CURRENT_UNAVAILABLE');
    const normalizedCwd = normalizeCwd(cwd);
    const normalizedMcpServers = [...mcpServers];
    const connection = await this.ensureConnection(normalizedMcpServers, check); check?.();
    const sessionWorkspace = this.buildSessionWorkspace(normalizedCwd);
    if (externalThreadId) {
      const existing = this.sessions.get(externalThreadId);
      if (existing?.poisoned) {
        this.logger.warn(`Devin ACP session ${externalThreadId} did not answer session/cancel; starting a fresh ACP session.`);
        this.sessions.delete(externalThreadId);
        return this.ensureSession(cwd, undefined, mcpServers, assertExecutionCurrent);
      }
      if (existing) {
        if (existing.cwd !== normalizedCwd) throw new Error('Devin ACP session cannot change its working directory.');
        if (JSON.stringify(existing.mcpServers) !== JSON.stringify(normalizedMcpServers)) {
          throw new Error('Devin ACP session tool policy changed; reset the Devin host before continuing.');
        }
        if (existing.processEpoch === this.processEpoch) {
          const run = existing.tail.then(() => this.reconcileSessionModel(connection, externalThreadId, existing, check), () => this.reconcileSessionModel(connection, externalThreadId, existing, check));
          existing.tail = run.then(() => undefined, () => undefined);
          await run;
          return { sessionId: externalThreadId, cwd: normalizedCwd, processEpoch: existing.processEpoch, resumed: false };
        }
      }
      const response = await this.restoreSession(connection, externalThreadId, sessionWorkspace, normalizedMcpServers);
      const configOptions = await bindDevinSessionModel(connection, externalThreadId, this.model, response.configOptions, () => { this.earlyModelUpdates.delete(externalThreadId); });
      const latestOptions = await this.rebindIfMismatched(connection, externalThreadId, this.earlyModelUpdates.get(externalThreadId) ?? configOptions);
      this.earlyModelUpdates.delete(externalThreadId);
      const restoredEpoch = this.requireProcessEpoch();
      const state: SessionState = { configOptions: latestOptions, cwd: normalizedCwd, processEpoch: restoredEpoch, mcpServers: normalizedMcpServers, tail: Promise.resolve() };
      this.sessions.set(externalThreadId, state);
      return { sessionId: externalThreadId, cwd: normalizedCwd, processEpoch: restoredEpoch, resumed: true };
    }

    const response = await guardedAcpRequest(check, () => withAcpDeadline(connection.agent.request(methods.agent.session.new, {
      ...sessionWorkspace,
      mcpServers: normalizedMcpServers,
    }), resolveDevinAcpIdleLimits().sessionNewMs, () => {
      this.logger.warn(`Devin ACP host ${this.model} did not answer session/new; restarting the Devin process.`);
      void this.lifecycle.dispose().catch(() => { this.logger.warn('Devin ACP restart after session/new timeout is incomplete; reset is required.'); });
    }));
    const sessionId = response.sessionId?.trim();
    if (!sessionId) throw new Error('Devin ACP did not return a session id.');
    const configOptions = await bindDevinSessionModel(connection, sessionId, this.model, response.configOptions, () => { this.earlyModelUpdates.delete(sessionId); }, check); check?.();
    const latestOptions = await this.rebindIfMismatched(connection, sessionId, this.earlyModelUpdates.get(sessionId) ?? configOptions, check); check?.();
    this.earlyModelUpdates.delete(sessionId);
    const processEpoch = this.requireProcessEpoch();
    this.sessions.set(sessionId, { configOptions: latestOptions, cwd: normalizedCwd, processEpoch, mcpServers: normalizedMcpServers, tail: Promise.resolve() });
    return { sessionId, cwd: normalizedCwd, processEpoch, resumed: false };
  }

  async supportsHttpMcp(): Promise<boolean> {
    await this.ensureConnection();
    return this.capabilities.mcpCapabilities?.http === true;
  }

  async prompt(sessionId: string, prompt: string, input: DevinAcpPromptInput): Promise<StopReason> {
    const check = captureExecutionCurrent(input.assertExecutionCurrent, input.signal); check?.();
    const captured = check ? { ...input, assertExecutionCurrent: check } : input;
    const session = this.sessions.get(sessionId);
    if (!session) throw new Error(`Devin ACP session is not registered: ${sessionId}`);
    const run = session.tail.then(() => this.promptNow(sessionId, prompt, captured), () => this.promptNow(sessionId, prompt, captured));
    session.tail = run.then(() => undefined, () => undefined);
    return run;
  }

  close(): Promise<void> {
    if (!this.closePromise) {
      this.closePromise = this.closeNow().finally(() => { this.closePromise = undefined; });
    }
    return this.closePromise;
  }

  private async closeNow(): Promise<void> {
    this.closing = true;
    this.status = 'offline';
    const lifecycle = this.lifecycle;
    // Interrupt initialize, but never dispose a config while its writes are pending.
    const stopping = lifecycle.child || lifecycle.connection ? lifecycle.dispose() : undefined;
    void stopping?.catch(() => { this.logger.warn('Devin ACP shutdown needs a reset retry.'); });
    if (this.starting) {
      try {
        await this.starting;
      } catch (error) {
        this.logger.debug(`Devin ACP startup stopped during shutdown: ${asError(error, 'Startup interrupted.').message}`);
      }
    }
    await stopping;
    await lifecycle.dispose();
    this.status = 'offline';
    this.starting = undefined;
    this.sessions.clear();
    this.earlyModelUpdates.clear();
  }

  private async ensureConnection(mcpServers: readonly McpServer[] = [], assertExecutionCurrent?: ExecutionCurrentCheck): Promise<ClientConnection> {
    const check = captureExecutionCurrent(assertExecutionCurrent); check?.();
    if (this.closing) throw new Error('Devin ACP host is closing; acquire a new host after reset.');
    if (this.starting) {
      await this.starting;
      check?.();
      return this.requireConnection();
    }
    if (this.lifecycle.disposal) {
      await this.lifecycle.disposal;
      check?.();
      return this.ensureConnection(mcpServers, check);
    }
    if (this.lifecycle.usable) return this.requireConnection();
    if (this.lifecycle.hasResources) throw new Error('Devin ACP cleanup is incomplete; reset the host before continuing.');
    this.closing = false;
    this.status = 'starting';
    this.starting = this.startConnection(mcpServers, check);
    try {
      await this.starting;
      check?.();
      return this.requireConnection();
    } finally {
      this.starting = undefined;
    }
  }

  private async startConnection(mcpServers: readonly McpServer[], assertExecutionCurrent?: ExecutionCurrentCheck): Promise<void> {
    const check = captureExecutionCurrent(assertExecutionCurrent);
    const lifecycle = this.lifecycle = new DevinCliAcpLifecycle();
    try {
      check?.();
      const spec = buildDevinCliLaunchSpec(this.model, resolveDevinCliPath());
      const config = await createDevinCliConfig(this.model, mcpServers, this.nativePolicy, handle => { lifecycle.config = handle; }, check);
      lifecycle.config = config;
      check?.();
      const suppressedCount = await suppressInheritedDevinMcp(spec.command, config, mcpServers.map(server => server.name), check);
      check?.();
      this.logger.debug(`Devin ACP private MCP overlay verified (${suppressedCount} inherited entries suppressed).`);
      if (this.closing) {
        throw new Error('Devin ACP host was closed during startup.');
      }
      // Devin 3000.3+ loads project MCP servers from the dedicated
      // `.devin/mcp_config.local.json`; passing the legacy `--config` file
      // bypasses that loader, so keep the ephemeral project overlay discoverable
      // from the child cwd and select only the model on the command line.
      const processEpoch = this.processEpoch = nanoid();
      const onFailure = (reason: 'exit' | 'error' | 'closed', error: Error): void => this.handleConnectionClosed(lifecycle, processEpoch, reason, error);
      check?.();
      const child = spawn(spec.command, spec.args, {
        env: devinAcpChildEnv(process.env),
        ...(config ? { cwd: config.cwd } : {}),
        shell: false,
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      });
      lifecycle.adoptChild(child, onFailure);
      const guardedStdout = child.stdout.pipe(createNdjsonFrameGuard());
      guardedStdout.once('error', error => onFailure('error', error));
      const app = client({ name: 'kalio' })
        .onRequest(methods.client.session.requestPermission, ({ params }) => this.handlePermission(params))
        .onNotification(methods.client.session.update, ({ params }) => this.handleSessionUpdate(params));
      const connection = app.connect(ndJsonStream(
        Writable.toWeb(child.stdin) as unknown as WritableStream<Uint8Array>,
        Readable.toWeb(guardedStdout) as unknown as ReadableStream<Uint8Array>,
      ));
      this.connection = connection;
      this.status = 'starting';
      void connection.closed.then(() => onFailure('closed', new Error('Devin ACP connection closed.')), () => onFailure('error', new Error('Devin ACP connection failed.')));
      const response = await lifecycle.initialize(guardedAcpRequest(check, () => connection.agent.request(methods.agent.initialize, {
        protocolVersion: PROTOCOL_VERSION,
        clientCapabilities: {},
        clientInfo: { name: 'kalio', title: 'Kalio', version: '0.1.0' },
      })));
      check?.();
      if (this.closing || !lifecycle.usable) throw new Error('Devin ACP host was closed during startup.');
      this.capabilities = response.agentCapabilities ?? {};
      this.status = 'online';
    } catch (error) {
      if (!this.closing) this.status = 'error';
      try { await lifecycle.dispose(); }
      catch { this.logger.warn('Devin ACP startup cleanup is incomplete; reset is required.'); }
      throw asError(error, 'Devin ACP initialization failed.');
    }
  }

  private buildSessionWorkspace(cwd: string): DevinSessionWorkspace {
    const configCwd = this.lifecycle.config?.cwd;
    if (!configCwd) return { cwd };
    const needsProjectDirectory = this.nativePolicy.filesystem || this.nativePolicy.terminal;
    return needsProjectDirectory && this.capabilities.sessionCapabilities?.additionalDirectories !== undefined
      ? { cwd: configCwd, additionalDirectories: [cwd] }
      : { cwd: configCwd };
  }

  private async restoreSession(connection: ClientConnection, sessionId: string, workspace: DevinSessionWorkspace, mcpServers: McpServer[]): Promise<{ configOptions?: SessionConfigOption[] | null }> {
    // Kalio already owns durable history; reattach without provider history replay.
    if (this.capabilities.sessionCapabilities?.resume) {
      try {
        return await connection.agent.request(methods.agent.session.resume, { sessionId, ...workspace, mcpServers });
      } catch (error) {
        throw asError(error, `Devin ACP could not resume persisted session ${sessionId}.`);
      }
    }
    // TODO: legacy fallback — load-only ACP agents cannot reattach without replay.
    if (this.capabilities.loadSession === true) {
      try {
        return await connection.agent.request(methods.agent.session.load, { sessionId, ...workspace, mcpServers });
      } catch (error) {
        throw asError(error, `Devin ACP could not load persisted session ${sessionId}.`);
      }
    }
    throw new Error('Devin ACP host restarted but the agent does not advertise session/load or session/resume.');
  }

  private async promptNow(sessionId: string, prompt: string, input: DevinAcpPromptInput): Promise<StopReason> {
    const check = captureExecutionCurrent(input.assertExecutionCurrent, input.signal); check?.();
    const connection = await this.ensureConnection([], check); check?.();
    if (input.images?.length && !this.capabilities.promptCapabilities?.image) {
      throw new Error('This Devin runtime does not accept image attachments. Choose another runtime or remove the image.');
    }
    const session = this.sessions.get(sessionId);
    if (!session || session.processEpoch !== this.processEpoch) throw new Error(`Devin ACP session ${sessionId} is not active on this host.`);
    // promptNow runs on session.tail, so this rebind cannot interleave with another prompt.
    await this.reconcileSessionModel(connection, sessionId, session, check); check?.();
    return runGuardedDevinPrompt(connection, session, sessionId, prompt, input, check);
  }

  /** A stale config_option_update can disagree with the setter response; re-set the same exact model once, the fresh setter response is authoritative. */
  private async rebindIfMismatched(connection: ClientConnection, sessionId: string, options: SessionConfigOption[] | undefined, check?: ExecutionCurrentCheck): Promise<SessionConfigOption[]> {
    try {
      assertDevinSessionModel(this.model, options);
      return options!;
    } catch (error) {
      if (!(error instanceof DevinModelBindingError) || !error.retryable) throw error;
      this.logger.warn(`Devin ACP session ${sessionId} model state disagreed with ${this.model}; rebinding once.`);
      return bindDevinSessionModel(connection, sessionId, this.model, options, () => { this.earlyModelUpdates.delete(sessionId); }, check);
    }
  }

  private async reconcileSessionModel(connection: ClientConnection, sessionId: string, session: SessionState, check?: ExecutionCurrentCheck): Promise<void> {
    if (session.active) {
      assertDevinSessionModel(this.model, session.configOptions);
      return;
    }
    session.configOptions = await this.rebindIfMismatched(connection, sessionId, session.configOptions, check);
  }

  private async handlePermission(params: RequestPermissionRequest): Promise<{ outcome: { outcome: 'cancelled' } | { outcome: 'selected'; optionId: string } }> {
    const session = this.sessions.get(params.sessionId);
    if (!session?.active) return { outcome: { outcome: 'cancelled' } };
    const decision = await session.active.onPermission(params);
    if (decision === 'cancel') return { outcome: { outcome: 'cancelled' } };
    const preferredKind = decision === 'accept' ? 'allow_once' : 'reject_once';
    const option = params.options.find((candidate) => candidate.kind === preferredKind)
      ?? params.options.find((candidate) => decision === 'accept' ? candidate.kind.startsWith('allow') : candidate.kind.startsWith('reject'));
    return option
      ? { outcome: { outcome: 'selected', optionId: option.optionId } }
      : { outcome: { outcome: 'cancelled' } };
  }

  private handleSessionUpdate(params: SessionNotification): void {
    const session = this.sessions.get(params.sessionId);
    if (!session && params.update.sessionUpdate === 'config_option_update') {
      this.earlyModelUpdates.set(params.sessionId, structuredClone(params.update.configOptions));
      return;
    }
    if (session && params.update.sessionUpdate === 'config_option_update') {
      session.configOptions = structuredClone(params.update.configOptions);
      try {
        assertDevinSessionModel(this.model, session.configOptions);
      } catch (error) {
        session.active?.rejectConnection(asError(error, 'Devin ACP model drift.'));
        if (session.active) {
          void this.connection?.agent.notify(methods.agent.session.cancel, { sessionId: params.sessionId }).catch(() => { this.logger.warn('Devin ACP model drift cancellation failed; closing host.'); });
          void this.close().catch(() => { this.logger.warn('Devin ACP model drift host shutdown failed.'); });
        }
      }
      return;
    }
    const active = this.sessions.get(params.sessionId)?.active;
    if (!active) return;
    const update = params.update;
    if ((update.sessionUpdate === 'agent_message_chunk' || update.sessionUpdate === 'agent_thought_chunk') && update.content.type === 'text') {
      if (update.sessionUpdate === 'agent_message_chunk') active.onText(update.content.text);
      else active.onThought(update.content.text);
      return;
    }
    if (update.sessionUpdate !== 'tool_call' && update.sessionUpdate !== 'tool_call_update') {
      active.onActivity?.(update.sessionUpdate);
      return;
    }
    {
      active.onToolActivity?.({
        toolCallId: update.toolCallId,
        kind: update.kind,
        name: update.name,
        title: update.title,
        status: update.status,
        rawInput: update.rawInput,
        rawOutput: update.rawOutput,
        content: update.content,
      });
    }
  }

  private handleConnectionClosed(lifecycle: DevinCliAcpLifecycle, processEpoch: string, reason: 'exit' | 'error' | 'closed', error: Error): void {
    if (lifecycle !== this.lifecycle || processEpoch !== this.processEpoch) return;
    lifecycle.fail(error);
    if (this.closing || this.status === 'offline') return;
    this.status = 'error';
    this.earlyModelUpdates.clear();
    for (const session of this.sessions.values()) session.active?.rejectConnection(error);
    if (!this.starting) void lifecycle.dispose().catch(() => { this.logger.warn('Devin ACP connection cleanup is incomplete; reset is required.'); });
    this.logger.warn(`Devin ACP host ${this.model} lost its process (${reason}).`);
  }

  private requireConnection(): ClientConnection {
    if (!this.connection || this.connection.signal.aborted) throw new Error(`Devin ACP host ${this.model} is not connected.`);
    return this.connection;
  }

  private requireProcessEpoch(): string {
    if (!this.processEpoch) throw new Error('Devin ACP process epoch is unavailable.');
    return this.processEpoch;
  }
}

@Injectable()
export class DevinAcpHostRegistry implements OnModuleDestroy {
  private readonly hosts = new Map<string, DevinAcpHost>();
  private resetPromise?: Promise<void>;

  constructor(private readonly probes: DevinCliProbeService) {}

  async get(model: string, scopeKey?: string, nativePolicy: DevinNativeToolsPolicy = DEFAULT_DEVIN_NATIVE_TOOLS_POLICY, assertExecutionCurrent?: ExecutionCurrentCheck): Promise<DevinAcpHost> {
    const check = captureExecutionCurrent(assertExecutionCurrent); check?.();
    if (this.resetPromise) await this.resetPromise;
    check?.();
    const normalizedModel = model.trim();
    if (!normalizedModel) throw new Error('Devin CLI model is required.');
    const key = scopeKey?.trim() ? `${normalizedModel}\u0000${scopeKey.trim()}` : normalizedModel;
    const existing = this.hosts.get(key);
    if (existing) {
      if (DEVIN_NATIVE_TOOL_CATEGORIES.some(category => existing.nativePolicy[category] !== nativePolicy[category])) {
        throw new Error('Devin native tool policy changed; reset the Devin host before continuing.');
      }
      return existing;
    }
    const host = new DevinAcpHost(normalizedModel, Object.freeze({ ...nativePolicy }));
    this.hosts.set(key, host);
    return host;
  }

  reset(): Promise<void> {
    if (!this.resetPromise) {
      this.resetPromise = this.resetNow().finally(() => { this.resetPromise = undefined; });
    }
    return this.resetPromise;
  }

  private async resetNow(): Promise<void> {
    const results = await Promise.allSettled([...this.hosts.entries()].map(async ([key, host]) => {
      await host.close();
      if (this.hosts.get(key) === host) this.hosts.delete(key);
    }));
    const errors = results.filter((result): result is PromiseRejectedResult => result.status === 'rejected');
    if (errors.length) throw new AggregateError(errors.map((result) => result.reason), 'Devin ACP reset failed.');
  }

  async getStatus(refresh = false): Promise<DevinCliIntegrationStatus> {
    const probe = await this.probes.getStatus(refresh);
    return {
      ...probe,
      hostCount: this.hosts.size,
      hosts: [...this.hosts.values()].map((host) => host.getStatus()),
    };
  }

  async onModuleDestroy(): Promise<void> {
    await Promise.all([...this.hosts.values()].map((host) => host.close()));
  }
}

function normalizeCwd(cwd: string): string {
  const value = cwd.trim();
  if (!value || !isAbsolute(value)) throw new Error('Devin ACP requires an absolute working directory.');
  return value;
}


function asError(error: unknown, fallback: string): Error {
  return error instanceof Error ? error : new Error(fallback);
}

type DevinAcpIntegrationStatus = 'starting' | 'online' | 'error' | 'offline';
