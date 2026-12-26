import type { Approval, CreateInput, CreateOptions, Envelope, Snapshot, SessionSnapshot } from '../protocol';
import { describeRejection, isRecord, parseCreateOptions, parseSession, parseSnapshot } from '../protocol';

export type RelayEvent =
  | { kind: 'snapshot'; instanceId: string; value: Snapshot; sequence: number }
  | { kind: 'session'; instanceId: string; value: SessionSnapshot }
  | { kind: 'session-error'; instanceId: string; sessionId: string; message: string }
  | { kind: 'hydrating'; instanceId: string }
  | { kind: 'offline'; instanceId: string }
  | { kind: 'revoked'; instanceId: string }
  | { kind: 'result'; instanceId: string; requestId: string; approvalId: string; status: string; reason?: string }
  | { kind: 'error'; instanceId: string; message: string };
export type PairReply = { v: 1; instanceId: string; deviceId: string; token: string };
type PendingCommand = { kind: 'options' | 'create' | 'message'; resolve: (value: never) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> };
const RECONNECT_MS = 1_500;
const RECONNECT_MAX_MS = 30_000;
const PING_MS = 20_000;
/** The relay answers every ping, so silence longer than this means a dead connection. */
const SILENCE_MS = 45_000;
type Outstanding = { approvalId: string; decision: 'approve'|'deny'; revision: string };
export class RelayClient {
  private socket: WebSocket | null = null;
  private listeners = new Set<(event: RelayEvent) => void>();
  private selectedSession: string | null = null;
  private snapshotAt = 0;
  private lastSequence = -1;
  private fresh = false;
  private hostOffline = false;
  private authenticated = false;
  private closed = false;
  private generation = 0;
  private outstanding = new Map<string, Outstanding>();
  private watchRequestId: string | null = null;
  private commands = new Map<string, PendingCommand>();
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private retries = 0;
  private revoked = false;
  private lastFrameAt = 0;
  private heartbeat: ReturnType<typeof setInterval> | null = null;
  constructor(private baseUrl: string, private pair: PairReply) {}
  get instanceId(): string { return this.pair.instanceId; }
  get deviceId(): string { return this.pair.deviceId; }
  get connectionKey(): string { return this.baseUrl + '|' + this.pair.instanceId; }
  credentials(): { relayUrl: string; pair: PairReply } { return { relayUrl: this.baseUrl, pair: { ...this.pair } }; }
  subscribe(listener: (event: RelayEvent) => void): () => void { this.listeners.add(listener); return () => this.listeners.delete(listener); }
  connect(): void {
    if (this.closed || this.revoked) return;
    if (this.reconnectTimer) { clearTimeout(this.reconnectTimer); this.reconnectTimer = null; }
    const generation = ++this.generation;
    this.socket?.close();
    this.authenticated = false; this.fresh = false; this.hostOffline = false; this.lastSequence = -1; this.snapshotAt = 0;
    this.watchRequestId = null;
    this.outstanding.clear();
    this.failCommands('The connection to the relay was lost.');
    this.stopHeartbeat();
    const url = new URL('/v1/device', this.baseUrl);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    const socket = new WebSocket(url); this.socket = socket;
    socket.onopen = () => { if (generation === this.generation) socket.send(JSON.stringify({ v: 1, type: 'auth', instanceId: this.pair.instanceId, token: this.pair.token })); };
    socket.onmessage = (event) => { if (generation === this.generation) this.receive(event.data); };
    socket.onclose = () => {
      if (generation !== this.generation) return;
      this.generation++;
      this.fresh = false;
      this.authenticated = false;
      this.watchRequestId = null;
      this.outstanding.clear();
      this.stopHeartbeat();
      this.failCommands('The connection to the relay was lost.');
      if (this.revoked) return;
      this.emit({ kind: 'offline', instanceId: this.instanceId });
      if (!this.closed) this.reconnectTimer = setTimeout(() => this.connect(), Math.min(RECONNECT_MAX_MS, RECONNECT_MS * 2 ** this.retries++));
    };
    // A failed connection also closes the socket; onclose reports it as offline and retries.
  }
  /** Call when the app returns to the foreground: timers were frozen and the socket may be dead. */
  wake(): void {
    if (this.closed || this.revoked) return;
    if (this.socket?.readyState === WebSocket.OPEN && Date.now() - this.lastFrameAt < PING_MS) return;
    this.retries = 0;
    this.reconnectNow();
  }
  /** True also while the Kalio host is offline: only the relay must answer. */
  relayConnected(): boolean { return this.socket?.readyState === WebSocket.OPEN && this.authenticated; }
  /** Asks the relay to delete this device's access. False when the relay is not connected: the access then stays valid. */
  unpair(): boolean {
    if (!this.relayConnected()) return false;
    this.send({ type: 'device.unpair' });
    return true;
  }
  private reconnectNow(): void {
    this.emit({ kind: 'hydrating', instanceId: this.instanceId });
    this.connect();
  }
  private startHeartbeat(): void {
    this.stopHeartbeat();
    this.heartbeat = setInterval(() => {
      if (Date.now() - this.lastFrameAt >= SILENCE_MS) this.reconnectNow();
      else this.send({ type: 'ping' });
    }, PING_MS);
  }
  private stopHeartbeat(): void { if (this.heartbeat) clearInterval(this.heartbeat); this.heartbeat = null; }
  watch(sessionId: string): void {
    const previousSession = this.selectedSession;
    this.selectedSession = sessionId || null;
    this.watchRequestId = null;
    if (!this.fresh) return;
    if (!sessionId) {
      if (previousSession) this.send({ type: 'session.unwatch' });
      return;
    }
    const requestId = this.id();
    this.watchRequestId = requestId;
    this.send({ type: 'session.watch', requestId, sessionId });
  }
  decide(approval: Approval, decision: 'approve' | 'deny', optionId?: string): string {
    if (!this.canDecide()) throw new Error('Kalio is offline or its state is out of date.');
    const requestId = this.id();
    this.outstanding.set(requestId, { approvalId: approval.id, decision, revision: approval.revision });
    this.send({ type: 'approval.decide', requestId, approvalId: approval.id, revision: approval.revision, argsSha256: approval.argsSha256, decision, ...(optionId ? { optionId } : {}) });
    return requestId;
  }
  /** Host online and the overview is fresh: required for any command that must reach Kalio. */
  canCommand(): boolean { return Boolean(this.socket?.readyState === WebSocket.OPEN && this.authenticated && this.fresh && !this.hostOffline); }
  requestCreateOptions(): Promise<CreateOptions> { return this.command<CreateOptions>('options', 'session.createOptions.get', {}, 15_000); }
  /** Resolves with the new session id once Kalio has created it; never retried automatically. */
  createSession(input: CreateInput): Promise<string> { return this.command<string>('create', 'session.create', { ...input }, 60_000); }
  sendMessage(sessionId: string, content: string): Promise<void> { return this.command<void>('message', 'session.message', { sessionId, content }, 30_000); }
  private command<T>(kind: PendingCommand['kind'], type: string, body: Record<string, unknown>, timeoutMs: number): Promise<T> {
    if (!this.canCommand()) return Promise.reject(new Error(describeRejection('instance_offline')));
    const requestId = this.id();
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => { this.commands.delete(requestId); reject(new Error('Kalio did not answer in time.')); }, timeoutMs);
      this.commands.set(requestId, { kind, resolve: resolve as (value: never) => void, reject, timer });
      this.send({ type, requestId, ...body });
    });
  }
  private failCommands(message: string): void {
    for (const pending of this.commands.values()) { clearTimeout(pending.timer); pending.reject(new Error(message)); }
    this.commands.clear();
  }
  private settle(requestId: unknown, kind: PendingCommand['kind'], value: unknown): void {
    const pending = typeof requestId === 'string' ? this.commands.get(requestId) : undefined;
    if (!pending || pending.kind !== kind) return;
    clearTimeout(pending.timer); this.commands.delete(requestId as string);
    if (value instanceof Error) pending.reject(value); else pending.resolve(value as never);
  }
  canDecide(): boolean { return Boolean(this.socket?.readyState === WebSocket.OPEN && this.authenticated && this.fresh && Date.now() - this.snapshotAt < 15000); }
  disconnect(): void { this.closed = true; if (this.reconnectTimer) clearTimeout(this.reconnectTimer); this.reconnectTimer = null; this.stopHeartbeat(); this.generation++; this.socket?.close(); this.pair.token = ''; this.watchRequestId = null; this.outstanding.clear(); this.failCommands('Disconnected.'); }
  private id(): string { return crypto.randomUUID(); }
  private send(data: Record<string, unknown>): void { if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify({ v: 1, instanceId: this.pair.instanceId, ...data })); }
  private emit(event: RelayEvent): void { this.listeners.forEach(listener => listener(event)); }
  private receive(raw: unknown): void {
    let data: unknown; try { data = JSON.parse(String(raw)); } catch { this.emit({ kind: 'error', instanceId: this.instanceId, message: 'The relay sent an unreadable message.' }); return; }
    if (!isRecord(data) || data.v !== 1 || data.instanceId !== this.pair.instanceId || typeof data.type !== 'string') return;
    this.lastFrameAt = Date.now();
    const envelope = data as unknown as Envelope;
    if (envelope.type === 'auth.accepted') { this.authenticated = true; this.retries = 0; this.startHeartbeat(); return; }
    if (envelope.type === 'auth.rejected' && !this.authenticated) {
      this.revoked = true;
      this.emit({ kind: 'revoked', instanceId: this.instanceId });
      return;
    }
    if (!this.authenticated) return;
    if (envelope.type === 'snapshot' && typeof envelope.sequence === 'number') {
      if (this.hostOffline || envelope.sequence <= this.lastSequence) return;
      const value = parseSnapshot(envelope.payload);
      if (!value || value.instance.id !== this.pair.instanceId) return;
      this.lastSequence = envelope.sequence; this.snapshotAt = Date.now(); this.fresh = true;
      this.emit({ kind: 'snapshot', instanceId: this.instanceId, value, sequence: envelope.sequence });
      if (this.selectedSession && !this.watchRequestId) this.watch(this.selectedSession);
    } else if (envelope.type === 'session.snapshot') {
      const sessionId = this.selectedSession;
      if (!this.fresh || !sessionId || !this.watchRequestId || envelope.requestId !== this.watchRequestId) return;
      const payload = envelope.payload;
      if (isRecord(payload) && typeof payload.error === 'string') {
        if (payload.error === 'relay_busy' || payload.error === 'watch_limit') this.watchRequestId = null;
        this.emit({ kind: 'session-error', instanceId: this.instanceId, sessionId, message: describeRejection(payload.error) });
        return;
      }
      const value = parseSession(payload);
      if (value && value.sessionId === this.selectedSession) this.emit({ kind: 'session', instanceId: this.instanceId, value });
    } else if (envelope.type === 'approval.result' && typeof envelope.requestId === 'string' && isRecord(envelope.payload) && typeof envelope.payload.approvalId === 'string' && typeof envelope.payload.status === 'string') {
      const expected = this.outstanding.get(envelope.requestId);
      if (!expected || expected.approvalId !== envelope.payload.approvalId) return;
      this.outstanding.delete(envelope.requestId);
      this.emit({ kind: 'result', instanceId: this.instanceId, requestId: envelope.requestId, approvalId: envelope.payload.approvalId, status: envelope.payload.status });
    } else if (envelope.type === 'approval.rejected' && typeof envelope.requestId === 'string' && typeof data.reason === 'string') {
      const expected = this.outstanding.get(envelope.requestId);
      if (!expected) return;
      this.outstanding.delete(envelope.requestId);
      this.emit({ kind: 'result', instanceId: this.instanceId, requestId: envelope.requestId, approvalId: expected.approvalId, status: 'rejected', reason: data.reason });
    } else if (envelope.type === 'session.createOptions') {
      const options = parseCreateOptions(envelope.payload);
      this.settle(envelope.requestId, 'options', options ?? new Error('Kalio sent unreadable chat options.'));
    } else if (envelope.type === 'session.created' && isRecord(envelope.payload) && typeof envelope.payload.sessionId === 'string') {
      this.settle(envelope.requestId, 'create', envelope.payload.sessionId);
    } else if (envelope.type === 'session.message.accepted') {
      this.settle(envelope.requestId, 'message', undefined);
    } else if (envelope.type === 'session.rejected' && isRecord(envelope.payload) && typeof envelope.payload.reason === 'string') {
      const pending = typeof envelope.requestId === 'string' ? this.commands.get(envelope.requestId) : undefined;
      if (pending) this.settle(envelope.requestId, pending.kind, new Error(describeRejection(envelope.payload.reason)));
    } else if (envelope.type === 'instance.online') {
      this.failCommands('Kalio reconnected. Try again.');
      this.hostOffline = false;
      this.lastSequence = -1;
      this.fresh = false;
      this.watchRequestId = null;
      this.outstanding.clear();
      this.emit({ kind: 'hydrating', instanceId: this.instanceId });
    } else if (envelope.type === 'instance.offline') {
      this.failCommands(describeRejection('instance_offline'));
      this.hostOffline = true;
      this.fresh = false;
      this.watchRequestId = null;
      this.emit({ kind: 'offline', instanceId: this.instanceId });
    }
  }
}
export function relayOrigin(relayUrl: string): string {
  const parsed = new URL(relayUrl);
  if (parsed.username || parsed.password || (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname)))) throw new Error('Enter an HTTPS relay address.');
  return parsed.origin;
}
export async function pairRelay(relayUrl: string, code: string): Promise<RelayClient> {
  const origin = relayOrigin(relayUrl);
  const response = await fetch(new URL('/v1/pair', origin), { method: 'POST', redirect: 'error', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) });
  if (!response.ok) throw new Error('Pairing failed. The code may be used or older than 2 minutes: create a new one and check the relay address.');
  const result: unknown = await response.json();
  if (!isRecord(result) || result.v !== 1 || typeof result.instanceId !== 'string' || typeof result.deviceId !== 'string' || typeof result.token !== 'string') throw new Error('The relay sent an unreadable pairing response.');
  return new RelayClient(origin, { v: 1, instanceId: result.instanceId, deviceId: result.deviceId, token: result.token });
}
