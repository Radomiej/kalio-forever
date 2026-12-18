// Inline modeler -> judge [-> signoff] -> final schema for the Blender harness (docs/spec/blender-render-tool.md §6).
// The optional sign-off judge (T-63) reviews only after the loop judge accepts and can still send the model back.

export const MODELER_TOOLS = ['blender_render', 'vfs_read', 'vfs_list', 'image_view'];
export const JUDGE_TOOLS = ['vfs_read', 'vfs_list', 'image_view'];

const slot = (id, label, slotType, personaId) => ({
  id, label, description: `${label} for the Blender harness.`, slotType,
  defaultPersonaId: personaId, allowedPersonaTags: [], required: true, canOverrideAtRunStart: true,
});

const routerNode = (id, label, roleSlotId, y) => ({
  id, label, kind: 'router', roleSlotId, maxToolAttempts: 8, toolOverride: { allowedToolNames: JUDGE_TOOLS },
  behavior: { mode: 'choose_one', fanOut: 'sequential', scoringPolicy: 'confidence',
    description: 'Finish only when every check passes; otherwise set routerOutput.nextAction="route_to" and routerOutput.targetNodeId="modeler".' },
  x: 360, y,
});

export function harnessSchema({ modelerPersonaId, judgePersonaId, signoffPersonaId }) {
  const accepted = signoffPersonaId ? 'signoff' : 'final';
  return {
    id: 'blender-harness',
    name: 'Blender Modeler and Judge',
    description: 'A modeler builds a Blender model; a judge compares renders with a reference and routes back until it passes.',
    version: '1',
    roleSlots: [
      slot('modeler', 'Blender Modeler', 'tool_executor', modelerPersonaId),
      slot('judge', 'Blender Judge', 'judge', judgePersonaId),
      ...(signoffPersonaId ? [slot('signoff', 'Blender Sign-off Judge', 'judge', signoffPersonaId)] : []),
      slot('finalizer', 'Harness Report', 'finalizer', judgePersonaId),
    ],
    nodes: [
      { id: 'modeler', label: 'Modeler', kind: 'role', roleSlotId: 'modeler', maxToolAttempts: 12,
        toolOverride: { allowedToolNames: MODELER_TOOLS }, x: 360, y: 40 },
      routerNode('judge', 'Judge', 'judge', 200),
      ...(signoffPersonaId ? [routerNode('signoff', 'Sign-off Judge', 'signoff', 280)] : []),
      { id: 'final', label: 'Harness Report', kind: 'artifact', roleSlotId: 'finalizer',
        behavior: { mode: 'finalize', description: 'Report the final render name and the judge verdict JSON.' }, x: 360, y: 380 },
    ],
    edges: [
      { id: 'modeler-judge', fromNodeId: 'modeler', toNodeId: 'judge' },
      { id: `judge-${accepted}`, fromNodeId: 'judge', toNodeId: accepted, label: 'accepted', selection: 'default' },
      { id: 'judge-modeler', fromNodeId: 'judge', toNodeId: 'modeler', label: 'rework', selection: 'continuation' },
      ...(signoffPersonaId ? [
        { id: 'signoff-final', fromNodeId: 'signoff', toNodeId: 'final', label: 'signed off', selection: 'default' },
        { id: 'signoff-modeler', fromNodeId: 'signoff', toNodeId: 'modeler', label: 'rework', selection: 'continuation' },
      ] : []),
    ],
    routerPolicy: { mode: 'evidence_first', mustAddressCriticFindings: true, canReturnNeedsMoreResearch: false },
    contextPolicy: {
      includeUserTask: true, includeProjectMemory: false, includeBrowserSession: false, includePriorDecisions: true,
      includeOtherAgentOutputs: true, includeToolResults: true, contextCompression: 'summary',
    },
    memoryPolicy: { persistFinalArtifact: false, persistRouterDecision: false },
    outputArtifactSchema: 'BlenderHarnessVerdict',
  };
}
