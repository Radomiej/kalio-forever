import { Injectable, Logger, Optional } from '@nestjs/common';
import type { ChatMessage, LLMImagePart, ToolMeta } from '@kalio/types';
import type { ContextManagedLLMMessage } from '../../common/utils/context-managed-llm-message.util';
import { LLMProviderError } from '../llm/providers/base-openai-compatible.provider';
import { CredentialsService } from '../credentials/credentials.service';
import { ImageHydratorService } from './image-hydrator.service';
import { RuntimeAuditLogger } from './runtime-audit-logger.service';
import { estimateMessageTokens, estimateToolTokens, getSafeContextTarget } from './llm-history.utils';

/** Model and judge record: docs/spec/tool-image-vision.md (T-11b). */
const NATIVE_IMAGE_TOOLS = new Set(['image_generate', 'image_edit', 'image_view']);
const IMAGE_MIME: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' };
export const MAX_TOOL_IMAGES = 2;
export const IMAGE_TOKEN_RESERVE = 3_300;
const REJECTION_TTL_MS = 60 * 60 * 1000;
const NON_IMAGE_CODES = new Set(['LLM_AUTH', 'LLM_QUOTA', 'LLM_RATE_LIMIT', 'LLM_PROVIDER_DOWN', 'LLM_TIMEOUT']);
const IMAGE_REJECTION = /\b(vision|multimodal|image_url|input_image|image input|images? (?:are|is) not supported|does not support images?)\b/i;
const CONTEXT_LIMIT = /context|token|too long|maximum length|max_tokens/i;
const LABEL = '[Kalio tool output, not a user message]';

export interface ToolImageRef { callId: string; toolName: string; path: string; mimeType: string }

export interface ToolImageSelectionInput {
  rawMessages: readonly ChatMessage[];
  prepared: readonly ContextManagedLLMMessage[];
  turnId?: string;
  vfsSessionId: string;
}

/** Native image results of the last assistant tool run of this turn, only when that run is complete (§9 J1/J2/J10). */
export function selectToolImageRefs(input: ToolImageSelectionInput): ToolImageRef[] {
  const lastAssistant = input.rawMessages.map((message) => message.role).lastIndexOf('assistant');
  const assistant = input.rawMessages[lastAssistant];
  if (!assistant?.toolCalls?.length || !input.turnId || assistant.turnId !== input.turnId) return [];
  const calls = new Map(assistant.toolCalls.map((call) => [call.id, call.name]));
  const after = input.rawMessages.slice(lastAssistant + 1);
  if (after.some((message) => message.role !== 'tool_result' || !message.toolCallId || !calls.has(message.toolCallId))) return [];
  if (assistant.toolCalls.some((call) => !after.some((message) => message.toolCallId === call.id))) return [];
  const preparedToolIds = new Set(input.prepared.flatMap((message) => (message.role === 'tool' && message.toolCallId ? [message.toolCallId] : [])));
  const refs: ToolImageRef[] = [];
  for (const message of after) {
    const toolName = calls.get(message.toolCallId ?? '') ?? '';
    if (!NATIVE_IMAGE_TOOLS.has(toolName) || !preparedToolIds.has(message.toolCallId ?? '')) continue;
    const ref = parseImageResult(message.content, input.vfsSessionId);
    if (ref) refs.push({ callId: message.toolCallId ?? '', toolName, ...ref });
  }
  return refs.slice(-MAX_TOOL_IMAGES);
}

function parseImageResult(content: string, vfsSessionId: string): Pick<ToolImageRef, 'path' | 'mimeType'> | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    return null; // Not a JSON success result (e.g. truncated legacy text): no image, the marker stays.
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const record = parsed as Record<string, unknown>;
  if (record['output_type'] !== 'image' || typeof record['path'] !== 'string' || !record['path'].trim()) return null;
  const ownVfs = record['vfs_session_id'];
  if (ownVfs !== undefined && ownVfs !== vfsSessionId) return null;
  const mimeType = IMAGE_MIME[record['path'].split('.').pop()?.toLowerCase() ?? ''];
  return mimeType ? { path: record['path'], mimeType } : null;
}

/** Only an explicit image-input refusal; real failures (429/5xx/auth/quota/context length) are never retried. */
export function isImageInputRejection(error: unknown): boolean {
  if (!(error instanceof LLMProviderError) || NON_IMAGE_CODES.has(error.code)) return false;
  const message = error.message;
  return /\b(400|404|415|422)\b/.test(message) && IMAGE_REJECTION.test(message) && !CONTEXT_LIMIT.test(message);
}

export interface ToolImageContext extends ToolImageSelectionInput {
  sessionId: string;
  executionProfileKind?: string;
  providerCompletesTurn?: boolean;
  provider?: string;
  model?: string;
  credentialKey?: string;
  toolMetas: ToolMeta[];
}

export interface ToolImagePlan {
  extra: ContextManagedLLMMessage[];
  fallback?: { note: ContextManagedLLMMessage; key: string; paths: string[] };
}

@Injectable()
export class ToolImageInputService {
  private readonly logger = new Logger(ToolImageInputService.name);
  private readonly rejected = new Map<string, number>();

  constructor(
    private readonly hydrator: ImageHydratorService,
    private readonly credentials: CredentialsService,
    @Optional() private readonly runtimeAudit?: RuntimeAuditLogger,
  ) {}

  async prepare(ctx: ToolImageContext): Promise<ToolImagePlan> {
    const directLlm = !ctx.providerCompletesTurn && (!ctx.executionProfileKind || ctx.executionProfileKind === 'direct-llm');
    if (!directLlm) return { extra: [] };
    const refs = selectToolImageRefs(ctx);
    if (refs.length === 0) return { extra: [] };
    const setting = await this.credentials.getToolImageInput();
    if (setting.mode === 'off') return { extra: [] };
    const key = `${ctx.provider ?? ''}|${ctx.credentialKey ?? ''}|${ctx.model ?? ''}`;
    const note = this.noteMessage(refs.map((ref) => ref.path));
    const rejectedAt = this.rejected.get(key);
    if (rejectedAt !== undefined && rejectedAt > setting.updatedAt && Date.now() - rejectedAt < REJECTION_TTL_MS) return { extra: [note] };
    const budget = getSafeContextTarget(await this.credentials.getContextWindowSize())
      - estimateToolTokens(ctx.toolMetas) - ctx.prepared.reduce((sum, message) => sum + estimateMessageTokens(message), 0);
    const fit = Math.max(0, Math.min(refs.length, Math.floor(budget / IMAGE_TOKEN_RESERVE)));
    const fitting = fit > 0 ? refs.slice(-fit) : []; // slice(-0) would return every ref
    const where = `(session ${ctx.sessionId}, turn ${ctx.turnId ?? 'none'})`;
    const dropped = refs.slice(0, refs.length - fitting.length).map((ref) => ref.path);
    if (dropped.length > 0) this.logger.warn(`Dropped ${dropped.length} tool image(s) over the context budget ${where}: ${JSON.stringify(dropped)}`);
    const parts = await this.hydrate(ctx.vfsSessionId, fitting);
    if (parts.length === 0) return { extra: [] };
    this.logger.log(`Attached ${parts.length} tool image(s) to the model request ${where}: ${JSON.stringify(parts.map(({ ref }) => ref.path))}`);
    const label = `${LABEL} Images returned by ${parts.map(({ ref }) => `${ref.toolName} (call ${JSON.stringify(ref.callId)}): ${JSON.stringify(ref.path)}`).join('; ')}. Use them to continue the task.`;
    return {
      extra: [{ role: 'user', syntheticToolImages: true, content: [{ type: 'text', text: label }, ...parts.map(({ part }) => part)] }],
      fallback: { note, key, paths: parts.map(({ ref }) => ref.path) },
    };
  }

  /** Streams with the planned images; on an image refusal before any output, retries once without them (D-16). */
  async send(
    plan: ToolImagePlan,
    history: ContextManagedLLMMessage[],
    stream: (messages: ContextManagedLLMMessage[]) => Promise<void>,
    retry: { allowed: () => boolean; reset: () => void; sessionId: string; turnId?: string },
  ): Promise<void> {
    try {
      await stream([...history, ...plan.extra]);
      return;
    } catch (error) {
      if (!plan.fallback || !retry.allowed() || !isImageInputRejection(error)) throw error;
      retry.reset();
      this.logger.warn(`Provider rejected tool image input for ${plan.fallback.key}; retrying once without images`);
      try {
        await stream([...history, plan.fallback.note]);
      } catch (second) {
        // A structured-output parse error means the provider accepted the plain request: keep it for the repair retry.
        if ((second as { code?: unknown })?.code !== 'LLM_BAD_STRUCTURED_OUTPUT') {
          this.logger.warn(`Retry without images also failed: ${second instanceof Error ? second.message : String(second)}`);
          throw error;
        }
        this.remember(plan.fallback.key, retry, error);
        throw second;
      }
      this.remember(plan.fallback.key, retry, error);
    }
  }

  private remember(key: string, retry: { sessionId: string; turnId?: string }, error: unknown): void {
    this.rejected.set(key, Date.now());
    const [provider, , model] = key.split('|');
    void this.runtimeAudit?.log({
      eventName: 'tool_image_input_rejected', sessionId: retry.sessionId, turnId: retry.turnId, status: 'failed',
      errorCode: (error as { code?: string })?.code, data: { provider, model },
    });
  }

  private noteMessage(paths: string[]): ContextManagedLLMMessage {
    return {
      role: 'user',
      syntheticToolImages: true,
      content: `${LABEL} This model rejected image input; the images at ${JSON.stringify(paths)} were not shown to you. Do not describe their content.`,
    };
  }

  private async hydrate(vfsSessionId: string, refs: ToolImageRef[]): Promise<Array<{ ref: ToolImageRef; part: LLMImagePart }>> {
    const out: Array<{ ref: ToolImageRef; part: LLMImagePart }> = [];
    for (const ref of refs) {
      try {
        const [part] = await this.hydrator.hydrate(vfsSessionId, [{ path: ref.path, mimeType: ref.mimeType }]);
        if (part) out.push({ ref, part });
      } catch (error) {
        this.logger.warn(`Skipping tool image ${ref.path}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    return out;
  }
}
