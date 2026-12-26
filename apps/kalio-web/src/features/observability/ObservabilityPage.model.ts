import type { AuditLogEntry } from '@kalio/types';
import { laneForEntry } from './TruthBoard';

export function formatTime(ts: number) {
  return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

export function formatDate(ts: number) {
  return new Date(ts).toLocaleDateString([], { month: 'short', day: 'numeric' });
}

export function formatMs(ms: number | null) {
  if (ms == null) return null;
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

export function isSameDay(a: number, b: number) {
  const da = new Date(a);
  const db = new Date(b);
  return da.getFullYear() === db.getFullYear() &&
         da.getMonth() === db.getMonth() &&
         da.getDate() === db.getDate();
}

/** True for strings that look like bare nanoid/UUID IDs (no spaces, 15-36 chars). */
export function isRawId(s: string): boolean {
  return s.length >= 15 && s.length <= 36 && /^[A-Za-z0-9_-]+$/.test(s);
}

export function searchableAuditText(entry: AuditLogEntry): string {
  const dataText = entry.data ? JSON.stringify(entry.data) : '';
  return [
    entry.id,
    entry.type,
    entry.label,
    entry.sessionId ?? '',
    dataText,
  ].join(' ').toLowerCase();
}

export function auditData(entry: AuditLogEntry): Record<string, unknown> {
  return entry.data && typeof entry.data === 'object' ? entry.data as Record<string, unknown> : {};
}

export function stringField(data: Record<string, unknown>, key: string): string | null {
  const value = data[key];
  return typeof value === 'string' && value.length > 0 ? value : null;
}

export function fileToolPath(data: Record<string, unknown>): string | null {
  const fileTool = data['fileTool'];
  if (!fileTool || typeof fileTool !== 'object') return null;
  const path = (fileTool as Record<string, unknown>)['path'];
  return typeof path === 'string' && path.length > 0 ? path : null;
}

export function isToolNoise(entry: AuditLogEntry): boolean {
  const data = auditData(entry);
  const kind = stringField(data, 'kind');
  const domain = stringField(data, 'domain');
  return kind === 'file_tool_call'
    || kind === 'file_tool_result'
    || domain === 'vfs'
    || domain === 'file'
    || /^vfs_|^fs_|file_search|grep/i.test(entry.label);
}

export function evidenceChips(entry: AuditLogEntry): string[] {
  const data = auditData(entry);
  return [
    stringField(data, 'kind'),
    stringField(data, 'architectureRunId') ?? stringField(data, 'runId'),
    stringField(data, 'nodeId') ?? stringField(data, 'roleSlotId'),
    fileToolPath(data),
  ].filter((value): value is string => Boolean(value)).slice(0, 4);
}

export function architectureRunId(entry: AuditLogEntry): string | null {
  const data = auditData(entry);
  return stringField(data, 'architectureRunId') ?? stringField(data, 'runId');
}

export function isArchitectureRunEvidenceEntry(entry: AuditLogEntry): boolean {
  return architectureRunId(entry) !== null
    && (laneForEntry(entry) === 'architecture' || laneForEntry(entry) === 'subagents' || isToolNoise(entry));
}

export function toolEvidenceLabel(entry: AuditLogEntry): string | null {
  const data = auditData(entry);
  const toolEvidence = data['toolEvidence'];
  if (toolEvidence && typeof toolEvidence === 'object' && !Array.isArray(toolEvidence)) {
    const evidence = toolEvidence as Record<string, unknown>;
    const successfulToolNames = evidence['successfulToolNames'];
    const toolResultCount = typeof evidence['toolResultCount'] === 'number' ? evidence['toolResultCount'] : 0;
    if (Array.isArray(successfulToolNames)) {
      const names = successfulToolNames.filter((value): value is string => typeof value === 'string' && value.length > 0);
      if (names.length > 0) {
        return `${names.slice(0, 3).join(', ')} (${toolResultCount || names.length})`;
      }
    }
  }
  const fileTool = data['fileTool'];
  if (fileTool && typeof fileTool === 'object') {
    const toolName = (fileTool as Record<string, unknown>)['toolName'];
    return typeof toolName === 'string' && toolName.length > 0 ? toolName : null;
  }
  if ((entry.type === 'tool_call' || entry.type === 'tool_result') && isToolNoise(entry)) {
    return entry.label;
  }
  return null;
}

export function incompleteReason(entry: AuditLogEntry): string | null {
  return stringField(auditData(entry), 'incompleteReason');
}

export function formatCompactNumber(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}m`;
  if (value >= 1_000) return `${Math.round(value / 100) / 10}k`;
  return String(value);
}

export function numberField(data: Record<string, unknown>, key: string): number {
  const value = data[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

export function tokenUsageFromEntry(entry: AuditLogEntry): { in: number; out: number; total: number } | null {
  const data = auditData(entry);
  const usage = data['usage'];
  if (!usage || typeof usage !== 'object' || Array.isArray(usage)) {
    const estimatedInput = numberField(data, 'estimatedInputTokens');
    const estimatedOutput = numberField(data, 'estimatedOutputTokens');
    const estimatedTotal = estimatedInput + estimatedOutput;
    return estimatedTotal > 0 ? { in: estimatedInput, out: estimatedOutput, total: estimatedTotal } : null;
  }
  const record = usage as Record<string, unknown>;
  const promptTokens = numberField(record, 'promptTokens');
  const completionTokens = numberField(record, 'completionTokens');
  const totalTokens = numberField(record, 'totalTokens') || promptTokens + completionTokens;
  return totalTokens > 0 ? { in: promptTokens, out: completionTokens, total: totalTokens } : null;
}

export function totalTokenUsage(entries: AuditLogEntry[]): { in: number; out: number; total: number } | null {
  const exactUsageEntries = entries.filter((entry) => {
    const usage = auditData(entry)['usage'];
    return usage && typeof usage === 'object' && !Array.isArray(usage);
  });
  const sourceEntries = exactUsageEntries.length > 0 ? exactUsageEntries : entries;
  const total = sourceEntries
    .map(tokenUsageFromEntry)
    .filter((usage): usage is { in: number; out: number; total: number } => usage !== null)
    .reduce((sum, usage) => ({
      in: sum.in + usage.in,
      out: sum.out + usage.out,
      total: sum.total + usage.total,
    }), { in: 0, out: 0, total: 0 });
  return total.total > 0 ? total : null;
}

export function formatTokenUsage(usage: { in: number; out: number; total: number }): string {
  return `tok ${formatCompactNumber(usage.total)} (${formatCompactNumber(usage.in)} in / ${formatCompactNumber(usage.out)} out)`;
}

export function buildWorkflowRows(entries: AuditLogEntry[]): Array<
  | { kind: 'entry'; entry: AuditLogEntry; createdAt: number }
  | { kind: 'architecture-run'; runId: string; entries: AuditLogEntry[]; createdAt: number }
  | { kind: 'session-group'; sessionId: string; entries: AuditLogEntry[]; createdAt: number }
> {
  const rows: Array<
    | { kind: 'entry'; entry: AuditLogEntry; createdAt: number }
    | { kind: 'architecture-run'; runId: string; entries: AuditLogEntry[]; createdAt: number }
    | { kind: 'session-group'; sessionId: string; entries: AuditLogEntry[]; createdAt: number }
  > = [];
  const architectureGroups = new Map<string, AuditLogEntry[]>();
  const sessionGroups = new Map<string, AuditLogEntry[]>();
  for (const entry of entries) {
    if (isArchitectureRunEvidenceEntry(entry)) {
      const runId = architectureRunId(entry);
      if (!runId) continue;
      architectureGroups.set(runId, [...(architectureGroups.get(runId) ?? []), entry]);
      continue;
    }
    if (entry.sessionId) {
      sessionGroups.set(entry.sessionId, [...(sessionGroups.get(entry.sessionId) ?? []), entry]);
      continue;
    }
    rows.push({ kind: 'entry', entry, createdAt: entry.createdAt });
  }
  for (const [runId, runEntries] of architectureGroups) {
    rows.push({
      kind: 'architecture-run',
      runId,
      entries: runEntries,
      createdAt: Math.max(...runEntries.map((entry) => entry.createdAt)),
    });
  }
  for (const [sessionId, sessionEntries] of sessionGroups) {
    rows.push({
      kind: 'session-group',
      sessionId,
      entries: sessionEntries,
      createdAt: Math.max(...sessionEntries.map((entry) => entry.createdAt)),
    });
  }
  return rows.sort((left, right) => right.createdAt - left.createdAt);
}
