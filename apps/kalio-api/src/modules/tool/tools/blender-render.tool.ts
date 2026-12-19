import { Injectable } from '@nestjs/common';
import type { ToolCallRequest } from '@kalio/types';
import { ConfirmedTool } from '../../../common/decorators/tool.decorator';
import { BlenderRenderService } from '../blender-render.service';
import { BLENDER_CAMERA_RANGE, BLENDER_MAX_CODE_CHARS, BLENDER_TIMEOUT_RANGE, parseBlenderRenderArgs, type BlenderRenderResult } from '../blender-render.helpers';

@Injectable()
@ConfirmedTool({
  name: 'blender_render',
  domain: 'image',
  description: `Run a Blender 4.x Python (bpy) script headless and render the result.
The script only builds geometry and materials in an empty scene (metres, Z up). Do not add cameras, lights or render settings: the renderer owns them.
Prefer the data and bmesh APIs over bpy.ops; Principled BSDF uses "Base Color".
The code is saved to models/<name>.py; outputs go to renders/<name>/: views.png (2x2 grid: top-left FRONT, top-right RIGHT, bottom-left TOP, bottom-right ISO 3/4), view_front|right|top|iso.png, model.glb and facts.json.
The result returns facts (object sizes, triangle counts, floating_objects, intersecting_pairs) or the script traceback. Use image_view on views.png to look at the model.
If the task gives a reference camera, pass it as camera on every render: the ISO tile is then shot from that angle so it matches the reference. For characters a close-up (target + frameM on the head) shows the face.
Use a new name for each revision (e.g. chair_v2) so earlier renders stay comparable.`,
  parameters: {
    type: 'object',
    required: ['name', 'code'],
    properties: {
      name: { type: 'string', pattern: '^[a-z0-9][a-z0-9_-]{0,39}$', description: 'Render name, e.g. "stool_v2" (a-z, 0-9, "_", "-"; max 40).' },
      code: { type: 'string', minLength: 1, maxLength: BLENDER_MAX_CODE_CHARS, description: 'The full bpy script.' },
      timeoutSec: {
        type: 'integer', minimum: BLENDER_TIMEOUT_RANGE.min, maximum: BLENDER_TIMEOUT_RANGE.max,
        description: `Timeout in seconds (default ${BLENDER_TIMEOUT_RANGE.default}).`,
      },
      camera: {
        type: 'object',
        required: ['azimuthDeg', 'elevationDeg'],
        description: 'Optional reference camera for the ISO tile (perspective). Default: azimuth 45, elevation about 30.',
        properties: {
          azimuthDeg: {
            type: 'number', minimum: -BLENDER_CAMERA_RANGE.azimuth, maximum: BLENDER_CAMERA_RANGE.azimuth,
            description: '0 = straight at the front; positive turns toward the model\'s right side (+X), negative toward its left.',
          },
          elevationDeg: {
            type: 'number', minimum: BLENDER_CAMERA_RANGE.elevationMin, maximum: BLENDER_CAMERA_RANGE.elevationMax,
            description: 'Degrees above the horizon (0 = eye level with the model centre).',
          },
          target: {
            type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3,
            description: 'Close-up: world point [x, y, z] in metres to aim at (e.g. the head centre). Give with frameM.',
          },
          frameM: {
            type: 'number', minimum: BLENDER_CAMERA_RANGE.frameMin, maximum: BLENDER_CAMERA_RANGE.frameMax,
            description: 'Close-up: metres that fill the frame around target (e.g. 0.5 for a face). Give with target.',
          },
        },
      },
    },
  },
})
export class BlenderRenderTool {
  constructor(private readonly renderer: BlenderRenderService) {}

  async execute(request: ToolCallRequest): Promise<BlenderRenderResult> {
    const args = parseBlenderRenderArgs(request.args);
    return this.renderer.render({
      ...args,
      vfsSessionId: request.vfsSessionId ?? request.sessionId,
      abortSignal: request.abortSignal,
    });
  }
}
