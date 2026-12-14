import type { AgentRunContext, HitlConfig as SharedHitlConfig } from '@kalio/types';
import type {
  HitlApprovalKind,
  HitlMode,
  HitlRuleDecision,
} from '@kalio/types';

export type {
  HitlApprovalKind,
  HitlConfig,
  HitlHardRule,
  HitlHardRuleInput,
  HitlMode,
  HitlRuleDecision,
  UpdateHitlConfigDto,
} from '@kalio/types';

export const HITL_MODES: readonly HitlMode[] = ['manual', 'auto', 'bypass', 'jev', 'ollama'];
export type ResolvedHitlConfig = SharedHitlConfig & Required<Pick<SharedHitlConfig,
  'jevInstructions' | 'jevApprovalThreshold' | 'jevFallbackToPersona' | 'rules'
>>;
export type HitlUnattendedFallback = SharedHitlConfig['unattendedFallback'];
export type HitlNotificationChannel = SharedHitlConfig['notificationChannel'];
export type HitlApprovalStatus = 'manual' | 'approved' | 'rejected';
export type HitlApprovalSource = 'manual' | 'auto' | 'bypass' | 'representative' | 'jev' | 'rule' | 'ollama';

export interface HitlApprovalRequest {
  kind: HitlApprovalKind;
  sessionId: string;
  name: string;
  args: Record<string, unknown>;
  abortSignal?: AbortSignal;
  agentRun?: AgentRunContext;
  displayLabel?: string;
  toolCallId?: string;
  /** Server execution identity used to resolve explanatory review context. */
  runId?: string;
  turnId?: string;
  promptMessageId?: string;
}

/** Who/what produced an automated decision, recorded in the audit trail (never credentials). */
export interface HitlApprovalEvaluator {
  personaId: string;
  executionProfileId?: string;
  executionProfileKind?: string;
  provider?: string;
  model?: string;
  risk?: string;
  latencyMs: number;
  /** Set when the evaluator failed and the request fell back to manual review. */
  error?: string;
}

export interface HitlApprovalResolution {
  status: HitlApprovalStatus;
  source: HitlApprovalSource;
  reason?: string;
  evaluator?: HitlApprovalEvaluator;
  /** In-process, one-use recheck; never serialized as approval authority. */
  validateBeforeExecution?: () => Promise<boolean>;
}

export interface HitlDecisionInput {
  personaId: string;
  request: HitlApprovalRequest;
}

export interface HitlDecisionResult {
  agree: boolean;
  reason: string;
  risk?: 'low' | 'medium' | 'high' | 'critical';
  decision?: HitlRuleDecision;
  evaluator?: Pick<HitlApprovalEvaluator, 'executionProfileId' | 'executionProfileKind' | 'provider' | 'model'>;
}

export function isHitlMode(value: string | null | undefined): value is HitlMode {
  return typeof value === 'string' && (HITL_MODES as readonly string[]).includes(value);
}

export function isHitlUnattendedFallback(value: string | null | undefined): value is HitlUnattendedFallback {
  return value === 'pause' || value === 'representative';
}

export function isHitlNotificationChannel(value: string | null | undefined): value is HitlNotificationChannel {
  return value === 'none' || value === 'telegram';
}
