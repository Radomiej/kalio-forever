import { describe, expect, it } from 'vitest';
import { extractVerdictJson, parseStoryVerdict } from './storyVerdict';

const STOOL_REJECT = JSON.stringify({
  render: 'stool_v2',
  accept: false,
  scores: { silhouette: 7, construction: 8, colour: 8, detail: 8, technical: 10 },
  verdict: 'I would send this back because the seat is too wide.',
  fixes: [
    { severity: 'blocking', part: 'Seat and legs', view: 'ISO', observed: 'too wide', expected: 'narrow', change: 'Reduce seat diameter to 0.32 m.' },
    { severity: 'polish', part: 'Rails', view: 'FRONT', observed: 'thin', expected: 'thicker', change: 'Thicken rails.' },
  ],
});

describe('parseStoryVerdict', () => {
  it('parses a client JSON verdict with scores on the documented 0-10 scale', () => {
    const verdict = parseStoryVerdict({ responseTexts: [STOOL_REJECT], decision: 'Send back stool_v2.', routedTo: ['modeler'] });

    expect(verdict.state).toBe('sent_back');
    expect(verdict.renderName).toBe('stool_v2');
    expect(verdict.lowestScore).toEqual({ label: 'silhouette', value: 7, scale: 10 });
    expect(verdict.scores).toHaveLength(5);
    expect(verdict.blockingCount).toBe(1);
    expect(verdict.fixes).toHaveLength(2);
    expect(verdict.fixes[0]).toMatchObject({ severity: 'blocking', part: 'Seat and legs', text: 'Reduce seat diameter to 0.32 m.' });
    expect(verdict.summary).toBe('I would send this back because the seat is too wide.');
    expect(verdict.decision).toBe('Send back stool_v2.');
  });

  it('accepts the legacy pass/score/blocking_issues verdict shape', () => {
    const verdict = parseStoryVerdict({
      responseTexts: ['```json\n{"score":9,"pass":true,"blocking_issues":[{"part":"legs","problem":"thin","fix":"thicker legs"}]}\n```'],
      routedTo: ['final'],
    });

    expect(verdict.state).toBe('accepted');
    expect(verdict.lowestScore).toEqual({ label: 'score', value: 9, scale: 10 });
    expect(verdict.blockingCount).toBe(1);
    expect(verdict.fixes[0]).toMatchObject({ severity: 'blocking', part: 'legs', text: 'thicker legs' });
  });

  it('uses an explicit scale and never invents one for out-of-range scores', () => {
    const explicit = parseStoryVerdict({ responseTexts: ['{"accept":true,"score":85,"scale":100}'], routedTo: [] });
    expect(explicit.lowestScore).toEqual({ label: 'score', value: 85, scale: 100 });

    const unknown = parseStoryVerdict({ responseTexts: ['{"accept":true,"score":85}'], routedTo: [] });
    expect(unknown.state).toBe('accepted');
    expect(unknown.lowestScore).toBeUndefined();
    expect(unknown.scores).toEqual([]);
  });

  it('reports "not parsed" with the router decision only when no verdict JSON is present', () => {
    const verdict = parseStoryVerdict({ responseTexts: ['The model looks fine to me.'], decision: 'Accept the model.', routedTo: ['final'] });

    expect(verdict.state).toBe('not_parsed');
    expect(verdict.decision).toBe('Accept the model.');
    expect(verdict.routedTo).toEqual(['final']);
    expect(verdict.scores).toEqual([]);
    expect(verdict.fixes).toEqual([]);
  });

  it('reports "not parsed" when JSON has no accept/pass flag instead of guessing from routing', () => {
    const verdict = parseStoryVerdict({ responseTexts: ['{"scores":{"a":3}}'], routedTo: ['modeler'] });
    expect(verdict.state).toBe('not_parsed');
  });

  it('takes the first parseable verdict from several candidate texts', () => {
    const verdict = parseStoryVerdict({ responseTexts: ['not json', `Handoff: ${STOOL_REJECT}`], routedTo: ['modeler'] });
    expect(verdict.state).toBe('sent_back');
  });
});

describe('extractVerdictJson', () => {
  it('finds a balanced object after prose, ignoring braces inside strings', () => {
    expect(extractVerdictJson('Decision: x. Handoff: {"accept":false,"verdict":"use {braces} here"} trailing')).toEqual({
      accept: false,
      verdict: 'use {braces} here',
    });
  });

  it('returns null for malformed JSON', () => {
    expect(extractVerdictJson('{"accept": tru')).toBeNull();
    expect(extractVerdictJson('')).toBeNull();
  });
});
