import type { RequestPermissionRequest, ToolCallContent } from '@agentclientprotocol/sdk';
import type { ExecutionCurrentCheck } from './devin-cli-acp.execution-guard';
import type { KalioMcpBridgeActivity } from '../../common/kalio-mcp-bridge-context';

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
  onTurnStart?: (onBridgeActivity?: KalioMcpBridgeActivity, signal?: AbortSignal) => (() => void) | void;
  onText: (text: string) => void;
  onThought: (text: string) => void;
  onToolActivity?: (activity: DevinAcpToolActivity) => void;
  /** The guard owns classification and the bounded native tool deadline. */
  onNativeToolWait?: (toolCallId: string, state: 'started' | 'settled') => void;
  /** Shared by the initial prompt and any same-turn summary follow-up. */
  idleNudgeState?: { sent: boolean };
  onIdleNudge?: () => void;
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

