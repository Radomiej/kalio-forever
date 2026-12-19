import type {
  ArchitectureExecutionEvent,
  ArchitectureGraphProjection,
  ArchitectureNodeKind,
  ArchitectureRun,
  ToolConfirmationRequest,
} from '@kalio/types';
import type { StoryFix, StoryVerdict } from './storyVerdict';

/** Card states; precedence (spec C6): failed > waiting > interrupted > running > stopped > done > queued > skipped. */
export type StoryCardState = 'failed' | 'waiting' | 'interrupted' | 'running' | 'stopped' | 'done' | 'queued' | 'skipped';

export type StoryRunInfo = Pick<ArchitectureRun, 'id' | 'status'>
  & Partial<Pick<ArchitectureRun, 'reasonCode' | 'rootSessionId' | 'branchSessionIds' | 'context' | 'prompt' | 'failure' | 'createdAt' | 'completedAt'>>;

export interface StoryInput {
  runId: string;
  run: StoryRunInfo | null;
  graph: ArchitectureGraphProjection | null;
  events: ArchitectureExecutionEvent[];
  /** Pending approvals already narrowed to this run's sessions. */
  pendingApprovals: ToolConfirmationRequest[];
}

export interface StoryLane {
  nodeId: string;
  label: string;
  kind?: ArchitectureNodeKind;
  roleSlotId?: string;
  sessionId?: string;
}

export interface StoryToolCount {
  name: string;
  count: number;
  failed: number;
  running: number;
}

export interface StoryCarryOver {
  fromVisitKey: string;
  fromNodeId: string;
  fromLabel: string;
  fromRound: number;
  fixes: StoryFix[];
}

export interface StoryVisit {
  /** `${runId}:${nodeId}:${node_started sequence}`; placeholders use `${runId}:${nodeId}:pending:${round}`. */
  key: string;
  nodeId: string;
  /** Display-only per-node ordinal (1-based). */
  ordinal: number;
  round: number;
  startSequence: number;
  endSequence?: number;
  lastSequence: number;
  state: StoryCardState;
  placeholder?: boolean;
  startedAt?: number;
  endedAt?: number;
  durationMs?: number;
  sessionId?: string;
  turnIds: string[];
  contractRetries: number;
  tools: StoryToolCount[];
  humanGateRequestIds: string[];
  outputText?: string;
  routedTo: string[];
  fanOutTo?: string[];
  verdict?: StoryVerdict;
  renderName?: string;
  failureMessage?: string;
  finalArtifact?: string;
  carryOver?: StoryCarryOver;
}

export interface StoryRound {
  index: number;
  /** nodeId -> visits of that lane in this round, oldest first (stack shows newest on top). */
  cells: Record<string, StoryVisit[]>;
  closedByVisitKey?: string;
}

export interface StoryEdge {
  id: string;
  fromKey: string;
  toKey: string;
  kind: 'handover' | 'route-back';
  label?: string;
}

export interface StoryModel {
  runId: string;
  lanes: StoryLane[];
  rounds: StoryRound[];
  visits: StoryVisit[];
  edges: StoryEdge[];
  runStatus: ArchitectureRun['status'] | 'unknown';
  live: boolean;
  runFailureMessage?: string;
  outerLoopTarget?: string;
  activeVisitKey?: string;
  lastEventAt?: number;
}
