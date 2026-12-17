import { describe, expect, it } from 'vitest';
import type { StoryVisit } from './executionGraphStory.types';
import { isRenderOverwrittenLater, leadSentence, resolveStoryKeyOutput, storyRenderPath } from './storyOutputRenderers';
import { parseStoryVerdict } from './storyVerdict';

function visit(overrides: Partial<StoryVisit> = {}): StoryVisit {
  return {
    key: 'run:n:1', nodeId: 'n', ordinal: 1, round: 1, startSequence: 1, lastSequence: 1, state: 'done',
    turnIds: [], contractRetries: 0, tools: [], humanGateRequestIds: [], routedTo: [], ...overrides,
  };
}

describe('resolveStoryKeyOutput', () => {
  it('shows the error first line before anything else on a failed card', () => {
    const output = resolveStoryKeyOutput(visit({ state: 'failed', failureMessage: 'Contract violation\nstack', outputText: 'Done.' }));
    expect(output).toEqual({ kind: 'failure', message: 'Contract violation' });
  });

  it('shows the verdict with the first blocking fix and the remaining count', () => {
    const verdict = parseStoryVerdict({
      responseTexts: ['{"accept":false,"fixes":[{"severity":"polish","change":"p"},{"severity":"blocking","part":"legs","change":"b"}]}'],
      routedTo: ['modeler'],
    });
    const output = resolveStoryKeyOutput(visit({ verdict }));
    expect(output).toMatchObject({ kind: 'verdict', firstFix: { part: 'legs', text: 'b' }, moreFixes: 1 });
  });

  it('shows the final artifact first line, then fan-out, then the lead sentence', () => {
    expect(resolveStoryKeyOutput(visit({ finalArtifact: 'The stool passed review.\nMore.' }))).toMatchObject({ kind: 'final', firstLine: 'The stool passed review.' });
    expect(resolveStoryKeyOutput(visit({ fanOutTo: ['body', 'head'] }))).toEqual({ kind: 'fan-out', targets: ['body', 'head'] });
    expect(resolveStoryKeyOutput(visit({ outputText: '**Built** the stool. Then more.\n\nPART: stool_v1' }))).toEqual({ kind: 'text', text: 'Built the stool.' });
    expect(resolveStoryKeyOutput(visit())).toEqual({ kind: 'none' });
  });
});

describe('leadSentence', () => {
  it('strips emphasis markers but keeps identifiers with underscores', () => {
    expect(leadSentence('# Done\n\nI rebuilt `body_v2` from **models/head_v2.py** today.')).toBe('Done');
    expect(leadSentence('I rebuilt `body_v2` from **models/head_v2.py** today.')).toBe('I rebuilt body_v2 from models/head_v2.py today.');
  });

  it('clips long sentences to 140 characters', () => {
    expect(leadSentence(`${'a'.repeat(200)}.`)).toHaveLength(140);
  });
});

describe('render identity (C4)', () => {
  it('keys the thumbnail by the handed-over render name', () => {
    expect(storyRenderPath(visit({ renderName: 'stool_v2' }))).toBe('renders/stool_v2/views.png');
    expect(storyRenderPath(visit())).toBeNull();
  });

  it('flags a render file modified after the visit ended', () => {
    const closed = visit({ startedAt: 1_000, endedAt: 40_000, durationMs: 39_000 });
    expect(isRenderOverwrittenLater(closed, 30_000)).toBe(false);
    expect(isRenderOverwrittenLater(closed, 40_500)).toBe(false);
    expect(isRenderOverwrittenLater(closed, 90_000)).toBe(true);
  });

  it('skips the check when backend timestamps do not cover the reported duration', () => {
    const compressed = visit({ startedAt: 1_000, endedAt: 1_010, durationMs: 31_000 });
    expect(isRenderOverwrittenLater(compressed, 90_000)).toBe(false);
    expect(isRenderOverwrittenLater(visit({ startedAt: 1_000 }), 90_000)).toBe(false);
  });
});
