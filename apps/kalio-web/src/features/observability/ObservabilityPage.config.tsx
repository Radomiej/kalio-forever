import { BrainCircuit, CheckCircle2, ShieldAlert, Wrench, XCircle, Zap } from 'lucide-react';
import type { AuditType } from '@kalio/types';
import type { laneForEntry } from './TruthBoard';

export const TYPE_CONFIG: Record<AuditType, { icon: React.ReactNode; cls: string; bg: string; short: string; label: string }> = {
  llm_request:          { icon: <BrainCircuit size={12} />, cls: 'text-info',     bg: 'bg-info/10',     short: 'LLM →',   label: 'LLM Request' },
  llm_response:         { icon: <BrainCircuit size={12} />, cls: 'text-info',     bg: 'bg-info/10',     short: '← LLM',   label: 'LLM Response' },
  tool_call:            { icon: <Wrench size={12} />,        cls: 'text-success', bg: 'bg-success/10', short: 'Tool →',  label: 'Tool Call' },
  tool_result:          { icon: <CheckCircle2 size={12} />,  cls: 'text-success', bg: 'bg-success/10', short: '← Tool',  label: 'Tool Result' },
  architecture_event:   { icon: <Zap size={12} />,           cls: 'text-warning',     bg: 'bg-warning/10',     short: 'Arch',    label: 'Architecture Event' },
  runtime_event:        { icon: <Zap size={12} />,           cls: 'text-cyan-300',    bg: 'bg-cyan-400/10',    short: 'Run',     label: 'Runtime Event' },
  error:                { icon: <XCircle size={12} />,       cls: 'text-error',       bg: 'bg-error/10',       short: 'Error',   label: 'Error' },
  raapp_native_call:    { icon: <Zap size={12} />,           cls: 'text-warning',     bg: 'bg-warning/10',     short: 'RA call', label: 'RA-App Native Call' },
  raapp_native_approved:{ icon: <CheckCircle2 size={12} />,  cls: 'text-warning',     bg: 'bg-warning/10',     short: 'RA ok',   label: 'RA-App Approved' },
  external_hitl:        { icon: <ShieldAlert size={12} />,   cls: 'text-purple-300',  bg: 'bg-purple-400/10',  short: 'HITL',    label: 'External HITL' },
  escalation:           { icon: <Zap size={12} />,           cls: 'text-error',       bg: 'bg-error/10',       short: '🔴 Alert', label: 'Escalation' },
};

export const ALL_TYPES = Object.keys(TYPE_CONFIG) as AuditType[];
export type AuditLaneId = ReturnType<typeof laneForEntry>;
export const LANE_ROW_CONFIG: Partial<Record<AuditLaneId, { icon: React.ReactNode; cls: string; bg: string; short: string; label: string }>> = {
  architecture: { icon: <Zap size={12} />, cls: 'text-warning', bg: 'bg-warning/10', short: 'Arch', label: 'Architecture Runtime' },
  subagents: { icon: <Wrench size={12} />, cls: 'text-indigo-300', bg: 'bg-indigo-400/10', short: 'Agent', label: 'Sub-agent Activity' },
  hooks: { icon: <ShieldAlert size={12} />, cls: 'text-purple-300', bg: 'bg-purple-400/10', short: 'HITL', label: 'Hooks/HITL' },
};
export type TimeRange = 'live' | '1h' | '6h' | '24h' | '7d' | 'all';
export const TIME_RANGES: { id: TimeRange; label: string; ms: number | null }[] = [
  { id: 'live', label: 'Live', ms: 5 * 60 * 1000 },
  { id: '1h',   label: '1h',  ms: 60 * 60 * 1000 },
  { id: '6h',   label: '6h',  ms: 6 * 60 * 60 * 1000 },
  { id: '24h',  label: '24h', ms: 24 * 60 * 60 * 1000 },
  { id: '7d',   label: '7d',  ms: 7 * 24 * 60 * 60 * 1000 },
  { id: 'all',  label: 'All', ms: null },
];
export type AuditViewMode = 'workflow' | 'tools' | 'all';
export const WORKFLOW_LANES = new Set(['llm', 'subagents', 'architecture', 'hooks', 'errors']);
