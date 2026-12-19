import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decideConfirmation, assertQaStack, approvalKey, RENDER_CAP_PER_VISIT } from './approval-policy.mjs';

const run = (over = {}) => ({ sessionIds: new Set(['root', 'branch-m']), visitIndex: 0, approvals: new Map(), ...over });
const req = (over = {}) => ({ type: 'tool_confirmation', toolName: 'blender_render', sessionId: 'branch-m', requestId: 'r1', ...over });

test('approves blender_render of a run session under the cap', () => {
  assert.deepEqual(decideConfirmation(req(), run()), { action: 'approve' });
});

test('denies the render past the cap in the same visit, with hand-over text', () => {
  const state = run({ approvals: new Map([[approvalKey('branch-m', 0), RENDER_CAP_PER_VISIT]]) });
  const decision = decideConfirmation(req(), state);
  assert.equal(decision.action, 'deny');
  assert.match(decision.message, /hand over to the judge/);
});

test('counts the cap per visit index', () => {
  const state = run({ visitIndex: 1, approvals: new Map([[approvalKey('branch-m', 0), RENDER_CAP_PER_VISIT]]) });
  assert.deepEqual(decideConfirmation(req(), state), { action: 'approve' });
});

test('counts the cap per branch session, so parallel specialists each get their own renders', () => {
  const state = run({ sessionIds: new Set(['root', 'branch-m', 'branch-h']), approvals: new Map([[approvalKey('branch-m', 0), RENDER_CAP_PER_VISIT]]) });
  assert.equal(decideConfirmation(req(), state).action, 'deny');
  assert.deepEqual(decideConfirmation(req({ sessionId: 'branch-h' }), state), { action: 'approve' });
});

for (const [label, over] of [
  ['another tool', { toolName: 'terminal_spawn' }],
  ['a lookalike tool name', { toolName: 'blender_render_x' }],
  ['a missing tool name', { toolName: undefined }],
  ['a session outside the run', { sessionId: 'other' }],
  ['another request type', { type: 'agent_budget' }],
]) {
  test(`leaves ${label} pending`, () => {
    assert.equal(decideConfirmation(req(over), run()).action, 'leave_pending');
  });
}

test('QA guard accepts the managed stack on kalio-qa.db and returns a loopback origin', () => {
  assert.equal(assertQaStack({ backendPort: 40123, databasePath: '/repo/data/kalio-qa.db' }), 'http://127.0.0.1:40123');
  assert.equal(assertQaStack({ backendPort: 40123, databasePath: 'C:\\repo\\data\\kalio-qa.db' }), 'http://127.0.0.1:40123');
});

for (const [label, state] of [
  ['missing state', null],
  ['the dev or prod database', { backendPort: 3016, databasePath: '/repo/data/kalio.db' }],
  ['a lookalike database name', { backendPort: 1, databasePath: '/repo/data/kalio-qa.db.bak' }],
  ['a missing port', { databasePath: '/repo/data/kalio-qa.db' }],
  ['an invalid port', { backendPort: 70000, databasePath: '/repo/data/kalio-qa.db' }],
]) {
  test(`QA guard refuses ${label}`, () => {
    assert.throws(() => assertQaStack(state), /Refusing to run/);
  });
}
