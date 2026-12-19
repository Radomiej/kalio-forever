import { Injectable, Logger, Optional } from '@nestjs/common';
import type { ChatMessage, LLMImagePart, ToolMeta } from '@kalio/types';
import type { ContextManagedLLMMessage } from '../../common/utils/context-managed-llm-message.util';
import { LLMProviderError } from '../llm/providers/base-openai-compatible.provider';
import { CredentialsService } from '../credentials/credentials.service';
import { ImageHydratorService } from './image-hydrator.service';
import { RuntimeAuditLogger } from './runtime-audit-logger.service';
import { ActiveTurnContextBudgetError, compactLLMHistory, estimateMessageTokens, estimateToolTokens, getSafeContextTarget } from './llm-history.utils';
import { downscaleImagePart, IMAGE_TOKEN_RESERVE, measureImagePart, MIN_IMAGE_TOKENS, type SizedImagePart } from './tool-image-budget.utils';

/** Model and judge record: docs/spec/tool-image-vision.md (T-11b). */
const NATIVE_IMAGE_TOOLS = new Set(['image_generate', 'image_edit', 'image_view']);
const IMAGE_MIME: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' };
/**
 * T-77 (D-78): history is append-only within a turn, so each image stays after the result that returned it and is
 * never moved or removed while the turn lasts; the cap only bounds a turn that views many images.
 */
export const MAX_TOOL_IMAGES = 8;
const LIMIT_REASON = `limit of ${MAX_TOOL_IMAGES} images`;
const REJECTION_TTL_MS = 60 * 60 * 1000;
const NON_IMAGE_CODES = new Set(['LLM_AUTH', 'LLM_QUOTA', 'LLM_RATE_LIMIT', 'LLM_PROVIDER_DOWN', 'LLM_TIMEOUT']);
const IMAGE_REJECTION = /\b(vision|multimodal|image_url|input_image|image input|images? (?:are|is) not supported|does not support images?)\b/i;
const CONTEXT_LIMIT = /context|token|too long|maximum length|max_tokens/i;
const LABEL = '[Kalio tool output, not a user message]';

export interface ToolImageRef { callId: string; toolName: string; path: string; mimeType: string }

export interface ToolImageSelectionInput {
  rawMessages: readonly ChatMessage[];
  prepared: readonly ContextManagedLLMMessage[];
  sessionId: string;
  turnId?: string;
  vfsSessionId: string;
}

/**
 * Native image results of every tool run of this turn, oldest first, newest call per path (rev 5 §12–§13).
 * Empty when this session's history ends with an assistant row or an incomplete tool run (protocol guard).
 */
export function selectToolImageRefs(input: ToolImageSelectionInput): ToolImageRef[] {
  if (!input.turnId) return [];
  const own = input.rawMessages.filter((message) => message.sessionId === input.sessionId);
  if (own.at(-1)?.role === 'assistant') return [];
  const preparedToolIds = new Set(input.prepared.flatMap((message) => (message.role === 'tool' && message.toolCallId ? [message.toolCallId] : [])));
  const callOwner = new Map<string, ChatMessage>(); // nearest preceding assistant row per call id
  const byPath = new Map<string, ToolImageRef>();
  let lastRun: { owner: ChatMessage; answered: Set<string> } | undefined;
  for (const message of own) {
    if (message.role === 'assistant' && message.toolCalls?.length) {
      for (const call of message.toolCalls) callOwner.set(call.id, message);
      if (message.turnId === input.turnId) lastRun = { owner: message, answered: new Set() };
      continue;
    }
    if (message.role !== 'tool_result' || !message.toolCallId) continue;
    const owner = callOwner.get(message.toolCallId);
    if (!owner || owner.turnId !== input.turnId) continue;
    if (lastRun?.owner === owner) lastRun.answered.add(message.toolCallId);
    const toolName = owner.toolCalls?.find((call) => call.id === message.toolCallId)?.name ?? '';
    if (!NATIVE_IMAGE_TOOLS.has(toolName) || !preparedToolIds.has(message.toolCallId)) continue;
    const ref = parseImageResult(message.content, input.vfsSessionId);
    if (!ref) continue;
    byPath.delete(ref.path); // re-insert so map order follows the newest call
    byPath.set(ref.path, { callId: message.toolCallId, toolName, ...ref });
  }
  const run = lastRun;
  if (run?.owner.toolCalls?.some((call) => !run.answered.has(call.id))) return [];
  return [...byPath.values()];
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
  if (record['output_type'] !== 'image' || typeof record['path'] !== 'string' || record['vfs_session_id'] !== vfsSessionId) return null;
  const path = record['path'].trim().replace(/^(\.\/)+/, '');
  const mimeType = IMAGE_MIME[path.split('.').pop()?.toLowerCase() ?? ''];
  return path && mimeType ? { path, mimeType } : null;
}

/** Only an explicit image-input refusal; real failures (429/5xx/auth/quota/context length) are never retried. */
export function isImageInputRejection(error: unknown): boolean {
  if (!(error instanceof LLMProviderError) || NON_IMAGE_CODES.has(error.code)) return false;
  const message = error.message;
  return /\b(400|404|415|422)\b/.test(message) && IMAGE_REJECTION.test(message) && !CONTEXT_LIMIT.test(message);
}

export interface ToolImageContext extends ToolImageSelectionInput {
  iteration?: number;
  executionProfileKind?: string;
  providerCompletesTurn?: boolean;
  provider?: string;
  model?: string;
  credentialKey?: string;
  toolMetas: ToolMeta[];
}

export interface ToolImagePlan {
  extra: ContextManagedLLMMessage[];
  /** Insertion index in the history for each `extra` message (T-77 anchoring); absent: all go at `insertAt`. */
  positions?: number[];
  /** Index in the prepared history to insert `extra` at: before trailing real user messages (judge note 4). */
  insertAt?: number;
  /** The prepared history recompacted to make room for the images (T-42); used for this request only. */
  history?: ContextManagedLLMMessage[];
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
    const insertAt = insertionIndex(ctx.prepared);
    const key = `${ctx.provider ?? ''}|${ctx.credentialKey ?? ''}|${ctx.model ?? ''}`;
    const rejectedAt = this.rejected.get(key);
    if (rejectedAt !== undefined && rejectedAt > setting.updatedAt && Date.now() - rejectedAt < REJECTION_TTL_MS) {
      return { extra: [this.noteMessage(refs.slice(-MAX_TOOL_IMAGES).map((ref) => ref.path))], insertAt };
    }
    const window = await this.credentials.getContextWindowSize();
    const hydrated = await this.hydrateNewestFirst(ctx.vfsSessionId, refs);
    const sized = await Promise.all(hydrated.attached.map(async ({ ref, part }) => ({ ref, ...await this.measure(ref, part) })));
    const needed = sized.reduce((sum, image) => sum + image.tokens, 0);
    const room = needed > budgetOf(window, ctx.toolMetas, ctx.prepared) ? this.makeRoom(ctx, window, sized, needed) : undefined;
    const fitted = await fitImages(sized, budgetOf(window, ctx.toolMetas, room ?? ctx.prepared));
    const attached = fitted.shown;
    const notShown = [...hydrated.notShown, ...fitted.dropped.map(({ ref }) => ({ ref, reason: 'context budget' as const }))]
      .sort((a, b) => refs.indexOf(a.ref) - refs.indexOf(b.ref));
    const plan = room ? { insertAt: insertionIndex(room), history: room } : { insertAt };
    const where = `(session ${ctx.sessionId}, turn ${ctx.turnId ?? 'none'}${ctx.iteration === undefined ? '' : `, iteration ${ctx.iteration}`})`;
    const dropped = notShown.filter(({ reason }) => reason === 'context budget').map(({ ref }) => ref.path);
    if (dropped.length > 0) this.logger.warn(`Dropped ${dropped.length} tool image(s) over the context budget ${where}: ${JSON.stringify(dropped)}`);
    const kept = attached.map(({ ref }) => JSON.stringify(ref.path)).join(' and ');
    const lines = notShown.map(({ ref, reason }) => `Not shown now: ${JSON.stringify(ref.path)} (${reason}).${
      reason === 'file unavailable' ? ''
        : attached.length === 0 ? ' Pixels are unavailable in this context; work from the text in tool results.'
          : reason === 'context budget'
            // T-42 loop guard: re-viewing it would only push out the image it is compared with.
            ? ` It does not fit in this request next to ${kept}. Do not call image_view for ${JSON.stringify(ref.path)} again in this turn; a new call would only push out ${kept}. Work from what you already noted about it.`
            : ' Call image_view again if you need it.'}`);
    if (attached.length === 0) return { extra: [{ role: 'user', syntheticToolImages: true, content: [LABEL, ...lines].join('\n') }], ...plan };
    this.logger.log(`Attached ${attached.length} tool image(s) to the model request ${where}: ${JSON.stringify(attached.map(({ ref }) => ref.path))}`);
    // T-77: one message per tool-result block, right after it; later requests only append, so the prompt cache keeps matching.
    const base = room ?? ctx.prepared;
    const groups = new Map<number, typeof attached>();
    for (const image of attached) {
      const at = Math.min(anchorAfter(base, [image.ref.callId]) ?? plan.insertAt, plan.insertAt);
      groups.set(at, [...(groups.get(at) ?? []), image]);
    }
    const anchored = [...groups.entries()].sort(([a], [b]) => a - b);
    const extra: ContextManagedLLMMessage[] = anchored.map(([, images]) => ({ role: 'user', syntheticToolImages: true, content: [
      { type: 'text', text: `${LABEL} Pixels of images returned by the tool call above are attached below. Its tool result shows the marker "[inline binary omitted; path=…]"; the image below is that file. Use it to continue the task.` },
      ...images.flatMap(({ ref, part, downscaled, size }) => [
        { type: 'text' as const, text: `Image: ${ref.toolName} (call ${JSON.stringify(ref.callId)}): ${JSON.stringify(ref.path)}${
          downscaled && size ? ` (downscaled to ${size.width}x${size.height} to fit the context)` : ''}` }, part]),
    ] }));
    const positions = anchored.map(([at]) => at);
    if (lines.length > 0) {
      extra.push({ role: 'user', syntheticToolImages: true, content: [LABEL, ...lines].join('\n') });
      positions.push(plan.insertAt);
    }
    return {
      extra, positions, insertAt: plan.insertAt,
      ...(room ? { history: room } : {}),
      fallback: { note: this.noteMessage(attached.map(({ ref }) => ref.path)), key, paths: attached.map(({ ref }) => ref.path) },
    };
  }

  private async measure(ref: ToolImageRef, part: LLMImagePart): Promise<SizedImagePart> {
    try {
      return await measureImagePart(part);
    } catch (error) {
      this.logger.warn(`Cannot read the size of tool image ${ref.path}, assuming ${IMAGE_TOKEN_RESERVE} tokens: ${error instanceof Error ? error.message : String(error)}`);
      return { part, tokens: IMAGE_TOKEN_RESERVE };
    }
  }

  /** Recompacts older-turn history with the images reserved; undefined when that cannot help (T-42). */
  private makeRoom(ctx: ToolImageContext, window: number, images: Array<{ ref: ToolImageRef }>, needed: number): ContextManagedLLMMessage[] | undefined {
    for (const reserve of [needed, images.length * MIN_IMAGE_TOKENS]) {
      let compacted: ContextManagedLLMMessage[];
      try {
        compacted = compactLLMHistory([...ctx.prepared], window, ctx.toolMetas, false, reserve);
      } catch (error) {
        if (!(error instanceof ActiveTurnContextBudgetError)) throw error;
        continue; // The active turn alone exceeds this reserve: try the smaller one, then downscale or drop.
      }
      if (compacted.length === ctx.prepared.length) return undefined;
      const toolIds = new Set(compacted.flatMap((message) => (message.role === 'tool' && message.toolCallId ? [message.toolCallId] : [])));
      if (!images.every(({ ref }) => toolIds.has(ref.callId))) continue;
      this.logger.log(`Made room for tool images: compacted ${ctx.prepared.length - compacted.length} older message(s) for this request (session ${ctx.sessionId}, turn ${ctx.turnId ?? 'none'})`);
      return compacted;
    }
    return undefined;
  }

  /** Streams with the planned images; on an image refusal before any output, retries once without them (D-16). */
  async send(
    plan: ToolImagePlan,
    history: ContextManagedLLMMessage[],
    stream: (messages: ContextManagedLLMMessage[]) => Promise<void>,
    retry: { allowed: () => boolean; reset: () => void; sessionId: string; turnId?: string },
  ): Promise<void> {
    const base = plan.history ?? history;
    try {
      await stream(place(base, plan.extra, plan.insertAt, plan.positions));
      return;
    } catch (error) {
      if (!plan.fallback || !retry.allowed() || !isImageInputRejection(error)) throw error;
      retry.reset();
      this.logger.warn(`Provider rejected tool image input for ${plan.fallback.key}; retrying once without images`);
      try {
        await stream(place(base, [plan.fallback.note], plan.insertAt));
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

  /** Newest first over every candidate, so a missing file falls back to the next older image (L5). Result is oldest first. */
  private async hydrateNewestFirst(vfsSessionId: string, refs: ToolImageRef[]): Promise<{
    attached: Array<{ ref: ToolImageRef; part: LLMImagePart }>;
    notShown: Array<{ ref: ToolImageRef; reason: typeof LIMIT_REASON | 'file unavailable' }>;
  }> {
    const attached: Array<{ ref: ToolImageRef; part: LLMImagePart }> = [];
    const notShown: Array<{ ref: ToolImageRef; reason: typeof LIMIT_REASON | 'file unavailable' }> = [];
    for (const ref of [...refs].reverse()) {
      if (attached.length >= MAX_TOOL_IMAGES) {
        notShown.push({ ref, reason: LIMIT_REASON });
        continue;
      }
      try {
        const [part] = await this.hydrator.hydrate(vfsSessionId, [{ path: ref.path, mimeType: ref.mimeType }]);
        if (part) attached.unshift({ ref, part });
        else notShown.push({ ref, reason: 'file unavailable' });
      } catch (error) {
        this.logger.warn(`Skipping tool image ${ref.path}: ${error instanceof Error ? error.message : String(error)}`);
        notShown.push({ ref, reason: 'file unavailable' });
      }
    }
    return { attached, notShown: notShown.reverse() };
  }
}

function insertionIndex(history: readonly ContextManagedLLMMessage[]): number {
  let index = history.length;
  while (index > 0 && history[index - 1]?.role === 'user' && !history[index - 1]?.syntheticToolImages) index--;
  return index;
}

/** Index just past the tool-result block holding the newest of these calls; undefined when none is in the history. */
function anchorAfter(history: readonly ContextManagedLLMMessage[], callIds: string[]): number | undefined {
  const ids = new Set(callIds);
  let last = -1;
  history.forEach((message, index) => { if (message.role === 'tool' && message.toolCallId && ids.has(message.toolCallId)) last = index; });
  if (last < 0) return undefined;
  let end = last + 1;
  while (history[end]?.role === 'tool') end++;
  return end;
}

function place(history: ContextManagedLLMMessage[], extra: ContextManagedLLMMessage[], at = history.length, positions?: number[]): ContextManagedLLMMessage[] {
  if (!positions) return [...history.slice(0, at), ...extra, ...history.slice(at)];
  const out: ContextManagedLLMMessage[] = [];
  for (let index = 0; index <= history.length; index++) {
    extra.forEach((message, k) => { if (Math.min(positions[k] ?? at, history.length) === index) out.push(message); });
    if (index < history.length) out.push(history[index] as ContextManagedLLMMessage);
  }
  return out;
}

type SizedToolImage = SizedImagePart & { ref: ToolImageRef };

function budgetOf(window: number, toolMetas: ToolMeta[], history: readonly ContextManagedLLMMessage[]): number {
  return getSafeContextTarget(window) - estimateToolTokens(toolMetas) - history.reduce((sum, message) => sum + estimateMessageTokens(message), 0);
}

/** Newest images first: all at full size, else all downscaled to an equal share, else one fewer (T-42). Result oldest first. */
async function fitImages(images: SizedToolImage[], budget: number): Promise<{ shown: SizedToolImage[]; dropped: SizedToolImage[] }> {
  for (let count = images.length; count >= 1; count--) {
    const set = images.slice(-count);
    if (set.reduce((sum, image) => sum + image.tokens, 0) <= budget) return { shown: set, dropped: images.slice(0, -count) };
    const share = Math.floor(budget / count);
    const scaled = await Promise.all(set.map(async (image): Promise<SizedToolImage | null> => {
      if (image.tokens <= share) return image;
      const smaller = await downscaleImagePart(image, share);
      return smaller ? { ...image, ...smaller } : null;
    }));
    if (scaled.every((image): image is SizedToolImage => image !== null)) return { shown: scaled, dropped: images.slice(0, -count) };
  }
  return { shown: [], dropped: images };
}
