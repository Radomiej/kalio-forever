import { test } from 'node:test';
import assert from 'node:assert/strict';
import { harnessSchema } from './harness-schema.mjs';

const edges = (schema) => schema.edges.map((e) => `${e.fromNodeId}->${e.toNodeId}:${e.selection ?? ''}`).sort();

test('without a sign-off judge the loop is modeler -> judge -> final', () => {
  const schema = harnessSchema({ modelerPersonaId: 'm', judgePersonaId: 'j' });
  assert.deepEqual(edges(schema), ['judge->final:default', 'judge->modeler:continuation', 'modeler->judge:']);
  assert.equal(schema.nodes.some((n) => n.id === 'signoff'), false);
});

test('a sign-off judge reviews after the loop judge accepts and can send the model back', () => {
  const schema = harnessSchema({ modelerPersonaId: 'm', judgePersonaId: 'j', signoffPersonaId: 's' });
  assert.deepEqual(edges(schema), [
    'judge->modeler:continuation', 'judge->signoff:default', 'modeler->judge:',
    'signoff->final:default', 'signoff->modeler:continuation',
  ]);
  assert.equal(schema.roleSlots.find((s) => s.id === 'signoff').defaultPersonaId, 's');
  const node = schema.nodes.find((n) => n.id === 'signoff');
  assert.equal(node.kind, 'router');
  assert.deepEqual(node.toolOverride.allowedToolNames, ['vfs_read', 'vfs_list', 'image_view']);
});
