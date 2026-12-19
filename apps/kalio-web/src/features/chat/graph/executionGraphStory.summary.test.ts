import { describe, expect, it } from 'vitest';
import type { ArchitectureExecutionEvent, ArchitectureGraphProjection } from '@kalio/types';
import stoolFixture from './__fixtures__/story-stool-reject-accept.json';
import rocketFixture from './__fixtures__/story-rocket-three-rounds.json';
import { buildExecutionGraphStory } from './executionGraphStory.model';
import {
  buildStoryAttention,
  buildStoryFilmstrip,
  buildStoryNowLine,
  buildStoryScoreSeries,
  referencePathFromPrompt,
} from './executionGraphStory.summary';
import type { StoryRunInfo } from './executionGraphStory.types';

interface Fixture { run: StoryRunInfo; graph: ArchitectureGraphProjection | null; events: ArchitectureExecutionEvent[] }
const stool = stoolFixture as unknown as Fixture;
const rocket = rocketFixture as unknown as Fixture;

function model(fixture: Fixture, events = fixture.events, run: Partial<StoryRunInfo> = {}) {
  return buildExecutionGraphStory({ runId: fixture.run.id, run: { ...fixture.run, ...run }, graph: fixture.graph, events, pendingApprovals: [] });
}

describe('buildStoryNowLine', () => {
  it('summarizes a finished run with the last verdict and nothing waiting', () => {
    expect(buildStoryNowLine(model(stool), { pendingApprovalCount: 0 })).toBe(
      'Round 2 · Run completed · last: ACCEPT 9/10 · nothing waiting on you',
    );
  });

  it('names the active card, its render, the last rejection and waiting approvals while live', () => {
    const live = model(stool, stool.events.filter((event) => event.sequence <= 50), { status: 'running' });
    expect(buildStoryNowLine(live, { pendingApprovalCount: 2, maxVisits: 5 })).toBe(
      'Round 2/5 · Modeler running · last: REJECT 7/10, Seat, all four legs and footrest rails · 2 approvals waiting on you',
    );
  });

  it('never says running for a run that is no longer live', () => {
    const dead = model(stool, stool.events.filter((event) => event.sequence <= 50), { status: 'running', reasonCode: 'runtime_missing' });
    expect(buildStoryNowLine(dead, { pendingApprovalCount: 0 })).toContain('Run interrupted');
  });
});

describe('buildStoryAttention', () => {
  it('counts this run\'s approvals and a stalled live run', () => {
    const live = model(stool, stool.events.filter((event) => event.sequence <= 50), { status: 'running' });
    const lastEventAt = live.lastEventAt ?? 0;
    expect(buildStoryAttention(live, { pendingApprovalCount: 1, now: lastEventAt + 1_000 })).toEqual({ count: 1, reasons: ['1 approval waiting'] });
    const stalled = buildStoryAttention(live, { pendingApprovalCount: 0, now: lastEventAt + 60 * 60_000 });
    expect(stalled.count).toBe(1);
    expect(stalled.reasons[0]).toMatch(/^no backend event for 60 min/);
  });

  it('raises nothing for a finished run', () => {
    expect(buildStoryAttention(model(stool), { pendingApprovalCount: 0, now: Date.now() })).toEqual({ count: 0, reasons: [] });
  });
});

describe('filmstrip and score series', () => {
  it('reads the reference image from the run prompt', () => {
    expect(referencePathFromPrompt(stool.run.prompt)).toBe('refs/uploads/2XwgdYh7jrJ3oBSIz2j7S.png');
    expect(referencePathFromPrompt('no reference')).toBeUndefined();
  });

  it('lists the reference and one judged render per round', () => {
    const strip = buildStoryFilmstrip(model(rocket), rocket.run.prompt);
    expect(strip.map((frame) => frame.label)).toEqual(['Reference', 'R1 rocket_v2', 'R2 rocket_v3', 'R3 rocket_v4']);
    expect(strip[1].path).toBe('renders/rocket_v2/views.png');
  });

  it('returns the lowest judge score per round', () => {
    expect(buildStoryScoreSeries(model(stool)).map((point) => point.score?.value)).toEqual([7, 9]);
  });
});
