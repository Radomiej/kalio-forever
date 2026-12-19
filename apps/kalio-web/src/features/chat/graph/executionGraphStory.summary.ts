import { formatStoryScore, type StoryScore, type StoryVerdict } from './storyVerdict';
import { storyRenderPath } from './storyOutputRenderers';
import type { StoryModel, StoryVisit } from './executionGraphStory.types';

const STALL_FLOOR_MS = 120_000;
const STALL_FACTOR = 5;

function laneLabel(model: StoryModel, nodeId: string): string {
  return model.lanes.find((lane) => lane.nodeId === nodeId)?.label ?? nodeId;
}

function realVisits(model: StoryModel): StoryVisit[] {
  return model.visits.filter((visit) => !visit.placeholder);
}

function lastVerdictVisit(model: StoryModel): StoryVisit | undefined {
  return [...realVisits(model)].reverse().find((visit) => visit.verdict);
}

export function describeVerdict(verdict: StoryVerdict, withReason: boolean): string {
  if (verdict.state === 'not_parsed') {
    return `decision: ${verdict.routedTo.length > 0 ? `route to ${verdict.routedTo.join(', ')}` : 'finish'}`;
  }
  const head = verdict.state === 'accepted' ? 'ACCEPT' : 'REJECT';
  const score = verdict.lowestScore ? ` ${formatStoryScore(verdict.lowestScore)}` : '';
  const fix = verdict.fixes.find((item) => item.severity === 'blocking') ?? verdict.fixes[0];
  const reason = withReason && verdict.state === 'sent_back' ? (fix?.part ?? verdict.summary) : undefined;
  return `${head}${score}${reason ? `, ${reason}` : ''}`;
}

function activityText(model: StoryModel): string {
  const active = model.visits.find((visit) => visit.key === model.activeVisitKey);
  if (active) {
    const what = active.state === 'waiting' ? 'waiting for your approval' : 'running';
    return [`${laneLabel(model, active.nodeId)} ${what}`, active.renderName ? `render ${active.renderName}` : null]
      .filter(Boolean)
      .join(' · ');
  }
  if (model.visits.some((visit) => visit.state === 'interrupted')) return 'Run interrupted (no live runtime)';
  if (model.runStatus === 'completed') return 'Run completed';
  if (model.runStatus === 'failed') return 'Run failed';
  if (model.runStatus === 'cancelled') return 'Run stopped';
  if (model.live) return 'Run starting';
  return 'Run interrupted (no live runtime)';
}

/** One-sentence header line (spec §9 "Now line"). */
export function buildStoryNowLine(model: StoryModel, options: { pendingApprovalCount: number; maxVisits?: number }): string {
  const round = `Round ${model.rounds.length}${options.maxVisits ? `/${options.maxVisits}` : ''}`;
  const verdictVisit = lastVerdictVisit(model);
  const last = verdictVisit?.verdict ? `last: ${describeVerdict(verdictVisit.verdict, true)}` : null;
  const waiting = options.pendingApprovalCount > 0
    ? `${options.pendingApprovalCount} approval${options.pendingApprovalCount === 1 ? '' : 's'} waiting on you`
    : 'nothing waiting on you';
  return [round, activityText(model), last, waiting].filter(Boolean).join(' · ');
}

function median(values: number[]): number {
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[middle - 1] + sorted[middle]) / 2 : sorted[middle];
}

/**
 * Attention counter (spec §9): this run's pending approvals, plus a stalled live run (no backend
 * event for several times the median step duration, measured from backend timestamps; needs at
 * least two finished steps and never fires below two minutes).
 */
export function buildStoryAttention(model: StoryModel, options: { pendingApprovalCount: number; now: number }): { count: number; reasons: string[] } {
  const reasons: string[] = [];
  if (options.pendingApprovalCount > 0) {
    reasons.push(`${options.pendingApprovalCount} approval${options.pendingApprovalCount === 1 ? '' : 's'} waiting`);
  }
  const durations = realVisits(model)
    .filter((visit) => visit.startedAt !== undefined && visit.endedAt !== undefined && visit.endedAt > visit.startedAt)
    .map((visit) => (visit.endedAt as number) - (visit.startedAt as number));
  if (model.live && model.lastEventAt !== undefined && durations.length >= 2) {
    const threshold = Math.max(STALL_FLOOR_MS, STALL_FACTOR * median(durations));
    const silentFor = options.now - model.lastEventAt;
    if (silentFor > threshold) reasons.push(`no backend event for ${Math.round(silentFor / 60_000)} min`);
  }
  return { count: reasons.length, reasons };
}

export function referencePathFromPrompt(prompt: string | undefined): string | undefined {
  return prompt ? /^REFERENCE:\s*(\S+)\s*$/m.exec(prompt)?.[1] : undefined;
}

export interface StoryFilmFrame {
  label: string;
  path: string;
  round?: number;
  visitKey?: string;
}

/** Reference plus one key image per round: the render the judge saw, else the last render handed over. */
export function buildStoryFilmstrip(model: StoryModel, prompt: string | undefined): StoryFilmFrame[] {
  const frames: StoryFilmFrame[] = [];
  const reference = referencePathFromPrompt(prompt);
  if (reference) frames.push({ label: 'Reference', path: reference });
  model.rounds.forEach((round) => {
    const visits = Object.values(round.cells).flat().filter((visit) => !visit.placeholder && visit.renderName)
      .sort((left, right) => left.startSequence - right.startSequence);
    const key = [...visits].reverse().find((visit) => visit.verdict?.renderName) ?? visits[visits.length - 1];
    const path = key ? storyRenderPath(key) : null;
    if (key && path) frames.push({ label: `R${round.index} ${key.renderName}`, path, round: round.index, visitKey: key.key });
  });
  return frames;
}

/** Lowest judge score per round (score sparkline). */
export function buildStoryScoreSeries(model: StoryModel): Array<{ round: number; score?: StoryScore }> {
  return model.rounds.map((round) => {
    const judged = Object.values(round.cells).flat().filter((visit) => visit.verdict)
      .sort((left, right) => right.startSequence - left.startSequence)[0];
    return { round: round.index, score: judged?.verdict?.lowestScore };
  });
}
