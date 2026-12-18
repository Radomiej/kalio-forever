// Inline modeler -> judge -> final schema for the Blender harness (docs/spec/blender-render-tool.md §6).

export const MODELER_TOOLS = ['blender_render', 'vfs_read', 'vfs_list', 'image_view'];
export const JUDGE_TOOLS = ['vfs_read', 'vfs_list', 'image_view'];

const slot = (id, label, slotType, personaId) => ({
  id, label, description: `${label} for the Blender harness.`, slotType,
  defaultPersonaId: personaId, allowedPersonaTags: [], required: true, canOverrideAtRunStart: true,
});

export function harnessSchema({ modelerPersonaId, judgePersonaId }) {
  return {
    id: 'blender-harness',
    name: 'Blender Modeler and Judge',
    description: 'A modeler builds a Blender model; a judge compares renders with a reference and routes back until it passes.',
    version: '1',
    roleSlots: [
      slot('modeler', 'Blender Modeler', 'tool_executor', modelerPersonaId),
      slot('judge', 'Blender Judge', 'judge', judgePersonaId),
      slot('finalizer', 'Harness Report', 'finalizer', judgePersonaId),
    ],
    nodes: [
      { id: 'modeler', label: 'Modeler', kind: 'role', roleSlotId: 'modeler', maxToolAttempts: 12,
        toolOverride: { allowedToolNames: MODELER_TOOLS }, x: 360, y: 40 },
      { id: 'judge', label: 'Judge', kind: 'router', roleSlotId: 'judge', maxToolAttempts: 8,
        toolOverride: { allowedToolNames: JUDGE_TOOLS },
        behavior: { mode: 'choose_one', fanOut: 'sequential', scoringPolicy: 'confidence',
          description: 'Finish only when every check passes; otherwise set routerOutput.nextAction="route_to" and routerOutput.targetNodeId="modeler".' },
        x: 360, y: 200 },
      { id: 'final', label: 'Harness Report', kind: 'artifact', roleSlotId: 'finalizer',
        behavior: { mode: 'finalize', description: 'Report the final render name and the judge verdict JSON.' }, x: 360, y: 360 },
    ],
    edges: [
      { id: 'modeler-judge', fromNodeId: 'modeler', toNodeId: 'judge' },
      { id: 'judge-final', fromNodeId: 'judge', toNodeId: 'final', label: 'accepted', selection: 'default' },
      { id: 'judge-modeler', fromNodeId: 'judge', toNodeId: 'modeler', label: 'rework', selection: 'continuation' },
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
