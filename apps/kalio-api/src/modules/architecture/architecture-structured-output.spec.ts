import { describe, expect, it } from 'vitest';
import {
  finalArtifactContractFromStructuredOutput,
  routerOutputFromStructuredOutput,
  routerOutputFromText,
  structuredRouteToCall,
} from './architecture-structured-output';

describe('architecture structured output', () => {
  it.each([0.99, '98%', 'unknown'])('normalizes a whole Codex router envelope with confidence %s', confidence => {
    const output = { routerOutput: {
      selectedStrategy: 'accept_verified_test_only_change', mergedDecision: 'Accept the verified tests.',
      acceptedInputs: ['Verifier ran 19 passing tests.'], rejectedInputs: [], unresolvedConflicts: [],
      risks: ['Only the requested unit-test scope is proven.'], confidence,
      nextAction: 'route_to', targetNodeId: 'final-artifact', response: 'Complete.',
    } };
    const parsed = routerOutputFromText(JSON.stringify(output));
    expect(parsed).toMatchObject({ nextAction: 'route_to', targetNodeId: 'final-artifact',
      confidence: typeof confidence === 'number' ? confidence : 1 });
    expect(structuredRouteToCall(output)).toMatchObject({ targetNodeId: 'final-artifact', response: 'Complete.' });
    expect(routerOutputFromStructuredOutput(output)).toEqual(parsed);
  });

  it.each([
    'not JSON', '{}', 'null', '[]',
    '{"routerOutput":{"nextAction":"invented","targetNodeId":"final-artifact"}}',
    'Example: {"nextAction":"route_to","targetNodeId":"final-artifact"}',
    '```json\n{"nextAction":"route_to","targetNodeId":"final-artifact"}\n```',
    '{"routerOutput":{"nextAction":"route_to","targetNodeId":"final-artifact"},"other":{}}',
  ])('does not extract a route from invalid or ambiguous text: %s', text => {
    expect(routerOutputFromText(text)).toBeNull();
  });

  it('preserves typed non-routing router decisions from provider structured output', () => {
    const output = {
      selectedStrategy: 'final-artifact',
      mergedDecision: 'Merge accepted implementation evidence.',
      acceptedInputs: [
        {
          fromSlot: 'implementer',
          insight: 'Build passed after the fix.',
          whyAccepted: 'Typed build evidence was present.',
          whyRejected: null,
        },
      ],
      rejectedInputs: [
        {
          fromSlot: 'critic',
          insight: 'Request another broad rewrite.',
          whyAccepted: null,
          whyRejected: 'No typed blocker was present.',
        },
      ],
      unresolvedConflicts: ['QA notes are advisory, not blocking.'],
      risks: [
        {
          risk: 'Regression may reappear.',
          mitigation: 'Keep the runtime contract test.',
          sourceSlot: 'critic',
        },
      ],
      confidence: 0.87,
      nextAction: 'finalize',
      targetNodeId: null,
      response: 'Finalize the typed evidence.',
    };

    expect(routerOutputFromStructuredOutput(output)).toEqual({
      selectedStrategy: 'final-artifact',
      mergedDecision: 'Merge accepted implementation evidence.',
      acceptedInputs: [
        {
          fromSlot: 'implementer',
          insight: 'Build passed after the fix.',
          whyAccepted: 'Typed build evidence was present.',
        },
      ],
      rejectedInputs: [
        {
          fromSlot: 'critic',
          insight: 'Request another broad rewrite.',
          whyRejected: 'No typed blocker was present.',
        },
      ],
      unresolvedConflicts: ['QA notes are advisory, not blocking.'],
      risks: output.risks,
      confidence: 0.87,
      nextAction: 'finalize',
      response: 'Finalize the typed evidence.',
    });
    expect(structuredRouteToCall(output)).toBeNull();
  });

  it('does not convert ask-human targets into route calls', () => {
    const output = {
      selectedStrategy: 'reviewer',
      mergedDecision: 'Human approval is required before Reviewer runs.',
      acceptedInputs: [],
      rejectedInputs: [],
      unresolvedConflicts: ['Router cannot safely choose the next node.'],
      risks: [],
      confidence: 0.2,
      nextAction: 'ask_human',
      targetNodeId: 'reviewer',
      response: 'Human approval is required before Reviewer runs.',
    };

    expect(routerOutputFromStructuredOutput(output)).toMatchObject({
      nextAction: 'ask_human',
      targetNodeId: 'reviewer',
    });
    expect(structuredRouteToCall(output)).toBeNull();
  });

  it('rejects malformed router and finalizer control objects', () => {
    expect(routerOutputFromStructuredOutput({
      nextAction: 'route_to',
      targetNodeId: 123,
      response: 'bad route root',
    })).toEqual({
      selectedStrategy: 'route_to',
      mergedDecision: 'bad route root',
      acceptedInputs: [],
      rejectedInputs: [],
      unresolvedConflicts: [],
      risks: [],
      confidence: 1,
      nextAction: 'route_to',
      response: 'bad route root',
    });
    expect(structuredRouteToCall({
      nextAction: 'route_to',
      targetNodeId: 123,
      response: 'bad route root',
    })).toBeNull();
    expect(finalArtifactContractFromStructuredOutput({
      answer: 'missing status',
    })).toBeNull();
  });
});
