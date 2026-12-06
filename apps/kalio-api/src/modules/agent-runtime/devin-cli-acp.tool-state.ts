import type { DevinAcpToolActivity } from './devin-cli-acp.types';
import { classifyDevinNativeTool } from './devin-native-tools';

export function bridgeWrapperTool(activity: DevinAcpToolActivity): string | undefined {
  const title = /^Calling (\S+) from kalio-runtime$/.exec(activity.title ?? '');
  const input = typeof activity.rawInput === 'object' && activity.rawInput !== null && !Array.isArray(activity.rawInput)
    ? activity.rawInput : undefined;
  if ((activity.rawInput != null && !input) || (activity.name != null && activity.name !== 'mcp_call_tool')) return undefined;
  if (input && (('server' in input && input.server !== 'kalio-runtime')
    || ('tool' in input && (typeof input.tool !== 'string' || (title && input.tool !== title[1]))))) return undefined;
  if (title) return title[1];
  if (activity.name === 'mcp_call_tool' && input && 'server' in input && input.server === 'kalio-runtime') {
    return 'tool' in input && typeof input.tool === 'string' ? input.tool : '';
  }
  return /^(mcp|mcp_call_tool|kalio-mcp-bridge)$/i.test(activity.kind ?? '') ? '' : undefined;
}

/** Identifier-only, one receipt per wrapper; ACP and bridge notifications can arrive in either order. */
export function createDevinToolState(onNativeWait?: (id: string, state: 'started' | 'settled') => void) {
  const pending = new Map<string, { kind: string; native: boolean }>();
  const terminal = new Set<string>();
  const wrappers = new Map<string, string>();
  const receipts = new Map<string, { toolName?: string; settled: boolean; wrapperId?: string }>();
  const nativeWaits = new Set<string>();
  const syncNative = (id: string) => {
    const waiting = pending.get(id)?.native === true;
    if (waiting === nativeWaits.has(id)) return;
    if (waiting) nativeWaits.add(id); else nativeWaits.delete(id);
    onNativeWait?.(id, waiting ? 'started' : 'settled');
  };
  const settle = (id: string) => { terminal.add(id); pending.delete(id); syncNative(id); };
  const reconcile = () => {
    for (const [id, toolName] of wrappers) {
      const matched = [...receipts].find(([, receipt]) => receipt.wrapperId === id)
        ?? [...receipts].find(([callId, receipt]) => !receipt.wrapperId && (callId === id
          // TODO: legacy fallback: ACP supplies no bridge request ID; match one receipt of the same tool, never a native call.
          || receipt.toolName === undefined || !toolName || receipt.toolName === toolName));
      if (!matched) continue;
      matched[1].wrapperId = id;
      if (matched[1].settled) settle(id);
    }
  };
  return {
    pending,
    tool(activity: DevinAcpToolActivity) {
      const id = activity.toolCallId;
      const wrapper = bridgeWrapperTool(activity);
      if (wrapper !== undefined) wrappers.set(id, wrapper);
      if (activity.status === 'completed' || activity.status === 'failed') settle(id);
      else if (!terminal.has(id) && (activity.status === 'pending' || activity.status === 'in_progress'
        || (activity.status == null && pending.has(id)))) {
        const prior = pending.get(id);
        const native = !wrappers.has(id) && (classifyDevinNativeTool(activity) !== undefined || prior?.native === true);
        pending.set(id, { kind: wrappers.has(id) ? 'bridge_wrapper' : activity.kind ?? prior?.kind ?? 'unknown', native });
      }
      reconcile();
      // Exact-ID legacy bridge results are safe only for unclassified calls, never native ones.
      if (receipts.get(id)?.settled && !pending.get(id)?.native) settle(id);
      syncNative(id);
    },
    bridge(callId: string, state: 'started' | 'waiting' | 'resolved' | 'settled', toolName?: string) {
      const receipt = receipts.get(callId) ?? { toolName, settled: false };
      receipt.settled ||= state === 'settled';
      receipts.set(callId, receipt);
      reconcile();
      if (receipt.settled && pending.has(callId) && !pending.get(callId)?.native) settle(callId);
    },
    release() { for (const id of nativeWaits) onNativeWait?.(id, 'settled'); nativeWaits.clear(); },
  };
}
