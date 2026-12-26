import { Injectable, Logger, OnModuleDestroy, OnModuleInit, Inject } from '@nestjs/common';
import type { ArchitectureRemoteGraphPort, ChatRemoteSupervisionPort, RemoteSupervisionPort, RemoteSupervisionSessionSnapshot } from '@kalio/types';
import { ARCHITECTURE_REMOTE_GRAPH_PORT, CHAT_REMOTE_SUPERVISION_PORT } from '@kalio/types';
import { nanoid } from 'nanoid';
import { createHash } from 'node:crypto';
import { hostname } from 'node:os';
import { RemoteSessionLaunchService } from './remote-session-launch.service';
import {
  CREATE_LIMIT_PER_MINUTE, DeviceRateLimiter, MAX_CONCURRENT_CREATES, MESSAGE_LIMIT_PER_MINUTE,
  OPTIONS_LIMIT_PER_MINUTE, isDeviceId, parseCreate, parseMessage,
} from './remote-relay-commands';
import { fitSession, MAX_FRAME_BYTES, type RemoteSessionPayload } from './remote-relay-payload';

const PING_INTERVAL_MS = 20_000;
const RELAY_SILENCE_MS = 60_000;

interface Envelope { v: 1; type: string; instanceId: string; requestId?: string; sequence?: number; payload?: Record<string, unknown> }
interface SessionWatch {
  deviceId: string;
  sessionId: string;
  requestId: string;
  refreshing: boolean;
  hash?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
@Injectable()
export class RemoteRelayService implements OnModuleInit, OnModuleDestroy, RemoteSupervisionPort {
  private readonly logger = new Logger(RemoteRelayService.name);
  private socket: WebSocket | null = null;
  private connectionGeneration = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  private retry = 0;
  private sequence = 0;
  private stopped = false;
  private authenticated = false;
  private refreshTimer: ReturnType<typeof setInterval> | undefined;
  private readonly watchedSessions = new Map<string, SessionWatch>();
  private refreshInFlight: { generation: number; promise: Promise<void> } | undefined;
  private lastSnapshotHash = '';
  private lastSnapshotSentAt = 0;
  private lastPingAt = 0;
  private lastPongAt = 0;
  private readonly enabled = ['true', '1'].includes(process.env['KALIO_REMOTE_RELAY_ENABLED']?.trim().toLowerCase() ?? '');
  private readonly limiter = new DeviceRateLimiter();
  private activeCreates = 0;
  private readonly instanceId = process.env['KALIO_REMOTE_RELAY_INSTANCE_ID'] ?? '';
  private readonly instanceName = process.env['KALIO_REMOTE_RELAY_INSTANCE_NAME']?.trim() || hostname();
  private readonly token = process.env['KALIO_REMOTE_RELAY_TOKEN'] ?? '';
  private readonly url = process.env['KALIO_REMOTE_RELAY_URL'] ?? '';

  constructor(
    @Inject(CHAT_REMOTE_SUPERVISION_PORT) private readonly chat: ChatRemoteSupervisionPort,
    @Inject(ARCHITECTURE_REMOTE_GRAPH_PORT) private readonly architecture: ArchitectureRemoteGraphPort,
    private readonly launch: RemoteSessionLaunchService,
  ) {}

  onModuleInit(): void {
    if (!this.enabled) return;
    this.validateConfiguration();
    this.connect();
  }
  onModuleDestroy(): void {
    this.stopped = true;
    this.connectionGeneration += 1;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    if (this.refreshTimer) clearInterval(this.refreshTimer);
    this.socket?.close(1000, 'shutdown');
    this.socket = null;
  }

  async snapshot() {
    const projection = await this.chat.snapshot();
    return { instance: { id: this.instanceId, name: this.instanceName || this.instanceId }, ...projection };
  }

  async session(sessionId: string): Promise<RemoteSupervisionSessionSnapshot | null> {
    const session = await this.chat.session(sessionId);
    if (!session) return null;
    for (const runId of session.architectureRunIds) {
      const projection = await this.architecture.getGraph(runId);
      if (projection) return { session: session.session, messages: session.messages,
        graph: { available: true, runId, projection } };
    }
    return { session: session.session, messages: session.messages,
      graph: { available: false, reason: session.architectureRunIds.length ? 'projection_unavailable' : 'no_architecture_run' } };
  }

  decide(input: Parameters<ChatRemoteSupervisionPort['decide']>[0]) {
    return this.chat.decide(input);
  }

  async createPairing(): Promise<{ code: string; expiresAt: number }> {
    if (!this.authenticated || this.socket?.readyState !== WebSocket.OPEN) throw new Error('REMOTE_RELAY_OFFLINE');
    const requestId = nanoid();
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pendingPairing.delete(requestId);
        reject(new Error('PAIRING_TIMEOUT'));
      }, 60_000);
      this.pendingPairing.set(requestId, { resolve, reject, timeout });
      if (!this.send('pair.create', { requestId })) {
        clearTimeout(timeout);
        this.pendingPairing.delete(requestId);
        reject(new Error('REMOTE_RELAY_OFFLINE'));
      }
    });
  }
  private readonly pendingPairing = new Map<string, {
    resolve: (value: { code: string; expiresAt: number }) => void;
    reject: (error: Error) => void;
    timeout: ReturnType<typeof setTimeout>;
  }>();

  private connect(): void {
    if (this.stopped || !this.enabled) return;
    try {
      const socket = new WebSocket(this.url);
      const generation = ++this.connectionGeneration;
      this.socket = socket;
      socket.addEventListener('open', () => {
        if (!this.isCurrentConnection(socket, generation)) return;
        this.authenticated = false;
        this.send('agent.authenticate', { token: this.token });
      });
      socket.addEventListener('message', event => {
        if (!this.isCurrentConnection(socket, generation)) return;
        void this.receive(event.data, socket, generation).catch(() => {
          this.logger.warn('Remote relay frame handling failed');
        });
      });
      socket.addEventListener('close', () => {
        if (!this.isCurrentConnection(socket, generation)) return;
        if (!this.authenticated) this.logger.warn('Remote relay closed the connection before accepting the token: check KALIO_REMOTE_RELAY_INSTANCE_ID, KALIO_REMOTE_RELAY_TOKEN and the relay KALIO_RELAY_AGENTS_JSON');
        this.disconnected(socket, generation);
      });
      socket.addEventListener('error', () => {
        if (!this.isCurrentConnection(socket, generation)) return;
        // A refused connect fires only 'error' in Node; calling close() while CONNECTING re-fires 'error'
        // and recursed until the stack overflowed, crashing the API whenever the relay stayed down.
        if (socket.readyState === WebSocket.OPEN) socket.close();
        else this.disconnected(socket, generation);
      });
    } catch {
      this.disconnected();
    }
  }

  private async receive(data: unknown, sourceSocket?: WebSocket, sourceGeneration?: number): Promise<void> {
    if (sourceSocket && sourceGeneration !== undefined && !this.isCurrentConnection(sourceSocket, sourceGeneration)) return;
    if (typeof data !== 'string') return;
    let envelope: unknown;
    try { envelope = JSON.parse(data) as unknown; } catch { return; }
    if (!isRecord(envelope) || envelope['v'] !== 1 || envelope['instanceId'] !== this.instanceId
      || typeof envelope['type'] !== 'string') return;
    const message = envelope as unknown as Envelope;
    if (message.type === 'auth.accepted') {
      if (this.authenticated) return;
      this.authenticated = true;
      this.retry = 0;
      this.lastPingAt = Date.now();
      this.logger.log('Remote relay connected and authenticated');
      if (this.refreshTimer) clearInterval(this.refreshTimer);
      this.refreshTimer = setInterval(() => { this.checkRelay(); void this.refreshProjection(false).catch(() => this.logger.warn('Remote projection refresh failed')); }, 2_000);
      this.refreshTimer.unref?.();
      await this.refreshProjection(true);
      return;
    }
    if (!this.authenticated) return;
    if (message.type === 'pong') {
      this.lastPongAt = Date.now();
      return;
    }
    if (message.type === 'pair.created' && message.requestId) {
      const pending = this.pendingPairing.get(message.requestId);
      const payload = message.payload;
      if (pending && payload && typeof payload['code'] === 'string' && typeof payload['expiresAt'] === 'number') {
        clearTimeout(pending.timeout);
        this.pendingPairing.delete(message.requestId);
        pending.resolve({ code: payload['code'], expiresAt: payload['expiresAt'] });
      }
      return;
    }
    if (message.type === 'session.unwatch' && typeof message.payload?.['deviceId'] === 'string') {
      this.watchedSessions.delete(message.payload['deviceId']);
      return;
    }
    if (message.type === 'session.watch' && message.requestId && message.payload
      && typeof message.payload['sessionId'] === 'string' && typeof message.payload['deviceId'] === 'string'
      && /^[a-zA-Z0-9_-]{1,128}$/.test(message.payload['deviceId'])) {
      const { sessionId, deviceId } = message.payload as { sessionId: string; deviceId: string };
      if (this.watchedSessions.size >= 20 && !this.watchedSessions.has(deviceId)) {
        this.send('session.snapshot', { requestId: message.requestId, deviceId, session: null, error: 'watch_limit' });
        return;
      }
      const watch: SessionWatch = { deviceId, sessionId, requestId: message.requestId, refreshing: false };
      this.watchedSessions.set(deviceId, watch);
      const socket = sourceSocket ?? this.socket;
      const generation = sourceGeneration ?? this.connectionGeneration;
      if (socket) await this.refreshWatch(watch, socket, generation, true);
      return;
    }
    if (message.requestId && message.payload && isDeviceId(message.payload['deviceId'])
      && ['session.createOptions.get', 'session.create', 'session.message'].includes(message.type)) {
      await this.handleSessionCommand(message.type, message.requestId, message.payload, message.payload['deviceId'], sourceSocket, sourceGeneration);
      return;
    }
    if (message.type === 'approval.decide' && message.requestId && message.payload) {
      const { approvalId, revision, argsSha256, decision, deviceId, optionId } = message.payload;
      const optionValid = optionId === undefined || (typeof optionId === 'string' && /^[A-Za-z0-9_.:-]{1,128}$/.test(optionId));
      const result = typeof approvalId === 'string' && typeof revision === 'string'
        && typeof argsSha256 === 'string' && typeof deviceId === 'string'
        && (decision === 'approve' || decision === 'deny') && optionValid
        ? await this.decide({ approvalId, revision, argsSha256, decision, deviceId, ...(typeof optionId === 'string' ? { optionId } : {}) })
        : { status: 'rejected' as const };
      if (sourceSocket && sourceGeneration !== undefined && !this.isCurrentConnection(sourceSocket, sourceGeneration)) return;
      this.send('approval.result', { requestId: message.requestId, approvalId, ...result, deviceId });
      await this.refreshProjection(false);
    }
  }

  private async handleSessionCommand(type: string, requestId: string, payload: Record<string, unknown>, deviceId: string,
    sourceSocket?: WebSocket, sourceGeneration?: number): Promise<void> {
    const stale = () => !!sourceSocket && sourceGeneration !== undefined && !this.isCurrentConnection(sourceSocket, sourceGeneration);
    const reject = (reason: string) => { if (!stale()) this.send('session.rejected', { requestId, deviceId, command: type, reason }); };
    this.limiter.prune();
    const limit = type === 'session.create' ? CREATE_LIMIT_PER_MINUTE : type === 'session.message' ? MESSAGE_LIMIT_PER_MINUTE : OPTIONS_LIMIT_PER_MINUTE;
    if (!this.limiter.allow(deviceId, type, limit)) return reject('rate_limited');
    try {
      if (type === 'session.createOptions.get') {
        const options = await this.launch.options();
        if (!stale()) this.send('session.createOptions', { requestId, deviceId, ...options });
        return;
      }
      if (type === 'session.message') {
        const parsed = parseMessage(payload, deviceId);
        if (!parsed.ok) return reject(parsed.reason);
        const status = await this.chat.submitPrompt({ sessionId: parsed.value.sessionId, content: parsed.value.content });
        if (status !== 'accepted') return reject(status);
        this.logger.log(`Remote message accepted session=${parsed.value.sessionId}`);
        if (!stale()) this.send('session.message.accepted', { requestId, deviceId, sessionId: parsed.value.sessionId });
        return;
      }
      const parsed = parseCreate(payload, deviceId);
      if (!parsed.ok) return reject(parsed.reason);
      if (this.activeCreates >= MAX_CONCURRENT_CREATES) return reject('rate_limited');
      this.activeCreates += 1;
      let result: Awaited<ReturnType<RemoteSessionLaunchService['create']>>;
      try { result = await this.launch.create(parsed.value); } finally { this.activeCreates -= 1; }
      if (result.status !== 'created') return reject(result.reason);
      if (!stale()) this.send('session.created', { requestId, deviceId, sessionId: result.sessionId });
    } catch (error) {
      this.logger.error(`Remote ${type} failed: ${error instanceof Error ? error.message : 'unknown error'}`);
      reject('launch_failed');
      return;
    }
    // Projection refresh is best-effort after creation: a failure here must not reject an already created session.
    if (type === 'session.create') {
      await this.refreshProjection(false).catch((error: unknown) => {
        this.logger.warn(`Remote projection refresh after create failed: ${error instanceof Error ? error.message : 'unknown error'}`);
      });
    }
  }

  private refreshProjection(force: boolean): Promise<void> {
    const socket = this.socket;
    const generation = this.connectionGeneration;
    if (!this.authenticated || !socket) return Promise.resolve();
    if (this.refreshInFlight?.generation === generation) return this.refreshInFlight.promise;
    const promise = this.refreshProjectionNow(force, socket, generation);
    this.refreshInFlight = { generation, promise };
    void promise.then(() => {
      if (this.refreshInFlight?.promise === promise) this.refreshInFlight = undefined;
    }, () => {
      if (this.refreshInFlight?.promise === promise) this.refreshInFlight = undefined;
    });
    return promise;
  }

  private async refreshProjectionNow(force: boolean, socket: WebSocket, generation: number): Promise<void> {
    if (!this.isCurrentConnection(socket, generation) || !this.authenticated) return;
    const current = await this.snapshot();
    if (!this.isCurrentConnection(socket, generation) || !this.authenticated) return;
    const snapshotHash = createHash('sha256').update(JSON.stringify(current)).digest('hex');
    if (force || snapshotHash !== this.lastSnapshotHash || Date.now() - this.lastSnapshotSentAt >= 10_000) {
      this.lastSnapshotHash = snapshotHash;
      this.lastSnapshotSentAt = Date.now();
      this.send('snapshot', current as unknown as Record<string, unknown>);
    }
    for (const watch of [...this.watchedSessions.values()]) {
      await this.refreshWatch(watch, socket, generation, force);
    }
  }

  private async refreshWatch(watch: SessionWatch, socket: WebSocket, generation: number, force: boolean): Promise<void> {
    const current = () => this.isCurrentConnection(socket, generation) && this.authenticated
      && this.watchedSessions.get(watch.deviceId) === watch;
    if (!current() || watch.refreshing) return;
    watch.refreshing = true;
    let payload: RemoteSessionPayload | { session: null; error: string };
    try {
      const session = await this.session(watch.sessionId);
      payload = session ? fitSession(session) : { session: null, error: 'session_not_found' };
    } catch {
      if (!current()) return;
      this.logger.warn('Remote watched session projection failed');
      payload = { session: null, error: 'projection_failed' };
    } finally {
      watch.refreshing = false;
    }
    if (!current()) return;
    const hash = createHash('sha256').update(JSON.stringify(payload)).digest('hex');
    if (force || watch.hash !== hash) {
      watch.hash = hash;
      this.send('session.snapshot', { ...payload, requestId: watch.requestId, deviceId: watch.deviceId });
    }
  }
  /** A sleeping laptop or changed network can leave a dead socket open for minutes. Older relays never answer, so only a stopped answer counts. */
  private checkRelay(): void {
    const now = Date.now();
    if (this.lastPongAt > 0 && now - this.lastPongAt >= RELAY_SILENCE_MS) {
      const socket = this.socket;
      this.disconnected();
      socket?.close();
      return;
    }
    if (now - this.lastPingAt < PING_INTERVAL_MS) return;
    this.lastPingAt = now;
    this.send('ping');
  }
  private isCurrentConnection(socket: WebSocket, generation: number): boolean {
    return this.socket === socket && this.connectionGeneration === generation;
  }
  private send(type: string, payload?: Record<string, unknown>): boolean {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) return false;
    const requestId = payload && typeof payload['requestId'] === 'string' ? payload['requestId'] as string : undefined;
    const cleanPayload = payload ? { ...payload } : undefined;
    if (cleanPayload) delete cleanPayload['requestId'];
    const envelope: Envelope = { v: 1, type, instanceId: this.instanceId, sequence: ++this.sequence,
      ...(requestId ? { requestId } : {}), ...(cleanPayload ? { payload: cleanPayload } : {}) };
    const frame = JSON.stringify(envelope);
    if (Buffer.byteLength(frame, 'utf8') > MAX_FRAME_BYTES) {
      this.logger.warn(`Remote ${type} frame is too large for the relay and was not sent`);
      return false;
    }
    this.socket.send(frame);
    return true;
  }
  private disconnected(socket?: WebSocket, generation?: number): void {
    if (socket && generation !== undefined && !this.isCurrentConnection(socket, generation)) return;
    this.authenticated = false;
    this.connectionGeneration += 1;
    if (this.refreshTimer) clearInterval(this.refreshTimer);
    this.refreshTimer = undefined;
    this.watchedSessions.clear();
    this.refreshInFlight = undefined;
    this.lastSnapshotHash = '';
    this.lastSnapshotSentAt = 0;
    this.lastPongAt = 0;
    this.socket = null;
    for (const [id, pending] of this.pendingPairing) {
      clearTimeout(pending.timeout);
      pending.reject(new Error('REMOTE_RELAY_OFFLINE'));
      this.pendingPairing.delete(id);
    }
    if (this.stopped || !this.enabled || this.reconnectTimer) return;
    const delay = Math.min(30_000, 500 * (2 ** Math.min(this.retry++, 6))) + Math.floor(Math.random() * 250);
    this.logger.warn(`Remote relay disconnected, retrying in ${Math.round(delay / 1000)}s`);
    this.reconnectTimer = setTimeout(() => { this.reconnectTimer = undefined; this.connect(); }, delay);
    this.reconnectTimer.unref?.();
  }
  private validateConfiguration(): void {
    if (!this.instanceId || !this.instanceName || !this.token || !this.url) throw new Error('REMOTE_RELAY_CONFIGURATION_REQUIRED');
    if (!/^[a-f0-9]{64}$/i.test(this.token)) throw new Error('REMOTE_RELAY_TOKEN_MUST_BE_64_HEX');
    const url = new URL(this.url);
    if (url.protocol !== 'wss:' && !(url.protocol === 'ws:' && ['localhost','127.0.0.1','[::1]'].includes(url.hostname))) {
      throw new Error('REMOTE_RELAY_URL_MUST_USE_WSS');
    }
  }
}
