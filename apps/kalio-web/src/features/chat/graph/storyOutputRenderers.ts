import type { StoryFix, StoryVerdict } from './storyVerdict';
import type { StoryVisit } from './executionGraphStory.types';

/** Key output shown on a Story card; one renderer wins, in registry order. */
export type StoryKeyOutput =
  | { kind: 'failure'; message: string }
  | { kind: 'verdict'; verdict: StoryVerdict; firstFix?: StoryFix; moreFixes: number }
  | { kind: 'final'; firstLine: string; text: string }
  | { kind: 'fan-out'; targets: string[] }
  | { kind: 'text'; text: string }
  | { kind: 'none' };

interface StoryOutputRenderer {
  id: StoryKeyOutput['kind'];
  matches: (visit: StoryVisit) => boolean;
  build: (visit: StoryVisit) => StoryKeyOutput;
}

const MAX_TEXT = 140;

function clip(text: string, max = MAX_TEXT): string {
  const single = text.replace(/\s+/g, ' ').trim();
  return single.length > max ? `${single.slice(0, max - 1).trimEnd()}…` : single;
}

function stripMarkdown(text: string): string {
  return text
    .split('\n')
    .filter((line) => !/^(RENDER|PART|REFERENCE):/.test(line.trim()))
    .join('\n')
    .replace(/\*\*|__|`/g, '')
    .replace(/^\s*(#+|>)\s*/gm, '')
    .trim();
}

/** Leading sentence of an agent hand-over (Kalio agent outputs lead with the outcome), ≤ 140 chars. */
export function leadSentence(text: string): string {
  const paragraph = stripMarkdown(text).split(/\n\s*\n/).find((part) => part.trim()) ?? '';
  const sentence = /^(.+?[.!?])(\s|$)/s.exec(paragraph.trim())?.[1] ?? paragraph;
  return clip(sentence);
}

export function firstLine(text: string): string {
  return clip(text.split('\n').find((line) => line.trim()) ?? '');
}

export const STORY_OUTPUT_RENDERERS: StoryOutputRenderer[] = [
  {
    id: 'failure',
    matches: (visit) => visit.state === 'failed' && Boolean(visit.failureMessage),
    build: (visit) => ({ kind: 'failure', message: firstLine(visit.failureMessage ?? '') }),
  },
  {
    id: 'verdict',
    matches: (visit) => Boolean(visit.verdict),
    build: (visit) => {
      const verdict = visit.verdict as StoryVerdict;
      const firstFix = verdict.fixes.find((fix) => fix.severity === 'blocking') ?? verdict.fixes[0];
      return { kind: 'verdict', verdict, firstFix, moreFixes: Math.max(0, verdict.fixes.length - 1) };
    },
  },
  {
    id: 'final',
    matches: (visit) => Boolean(visit.finalArtifact),
    build: (visit) => ({ kind: 'final', firstLine: firstLine(visit.finalArtifact ?? ''), text: visit.finalArtifact ?? '' }),
  },
  {
    id: 'fan-out',
    matches: (visit) => (visit.fanOutTo?.length ?? 0) > 0,
    build: (visit) => ({ kind: 'fan-out', targets: visit.fanOutTo ?? [] }),
  },
  {
    id: 'text',
    matches: (visit) => Boolean(visit.outputText?.trim()),
    build: (visit) => ({ kind: 'text', text: leadSentence(visit.outputText ?? '') }),
  },
];

export function resolveStoryKeyOutput(visit: StoryVisit): StoryKeyOutput {
  return STORY_OUTPUT_RENDERERS.find((renderer) => renderer.matches(visit))?.build(visit) ?? { kind: 'none' };
}

/** VFS path of the render handed over by this visit (C4: keyed by render name, never "newest file"). */
export function storyRenderPath(visit: StoryVisit): string | null {
  return visit.renderName ? `renders/${visit.renderName}/views.png` : null;
}

const OVERWRITE_TOLERANCE_MS = 1_000;

/**
 * C4: true when the render file changed after the visit ended. Only judged when the visit's own
 * backend timestamps are consistent with its reported duration (audit-reconstructed runs compress
 * event times; there the check is skipped rather than guessed).
 */
export function isRenderOverwrittenLater(visit: StoryVisit, fileUpdatedAt: number | undefined): boolean {
  if (fileUpdatedAt === undefined || visit.startedAt === undefined || visit.endedAt === undefined) return false;
  const span = visit.endedAt - visit.startedAt;
  if (visit.durationMs !== undefined && span < visit.durationMs * 0.5) return false;
  return fileUpdatedAt > visit.endedAt + OVERWRITE_TOLERANCE_MS;
}
