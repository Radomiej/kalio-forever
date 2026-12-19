import { Reflector } from '@nestjs/core';
import { describe, expect, it, vi } from 'vitest';
import type { ToolCallRequest } from '@kalio/types';
import { TOOL_METADATA, type ToolOptions } from '../../../common/decorators/tool.decorator';
import type { BlenderRenderService } from '../blender-render.service';
import { BlenderRenderTool } from './blender-render.tool';

function setup() {
  const render = vi.fn().mockResolvedValue({ ok: true });
  const tool = new BlenderRenderTool({ render } as unknown as BlenderRenderService);
  return { tool, render };
}

const request = (args: Record<string, unknown>, extra: Partial<ToolCallRequest> = {}) =>
  ({ id: 'c1', name: 'blender_render', sessionId: 's1', args, ...extra }) as ToolCallRequest;

describe('BlenderRenderTool', () => {
  it('requires confirmation and uses the image domain', () => {
    const meta = new Reflector().get<ToolOptions>(TOOL_METADATA, BlenderRenderTool);
    expect(meta.name).toBe('blender_render');
    expect(meta.requiresConfirmation).toBe(true);
    expect(meta.domain).toBe('image');
  });

  it('renders in the VFS session with the default timeout and passes the abort signal', async () => {
    const { tool, render } = setup();
    const abortSignal = new AbortController().signal;
    await tool.execute(request({ name: 'stool_v1', code: 'import bpy' }, { vfsSessionId: 'vfs-1', abortSignal }));
    expect(render).toHaveBeenCalledWith({ name: 'stool_v1', code: 'import bpy', timeoutSec: 120, vfsSessionId: 'vfs-1', abortSignal });
  });

  it('falls back to the chat session id for the VFS', async () => {
    const { tool, render } = setup();
    await tool.execute(request({ name: 'a', code: 'x', timeoutSec: 30 }));
    expect(render).toHaveBeenCalledWith(expect.objectContaining({ vfsSessionId: 's1', timeoutSec: 30 }));
  });

  it('passes an optional reference camera through to the renderer', async () => {
    const { tool, render } = setup();
    await tool.execute(request({ name: 'a', code: 'x', camera: { azimuthDeg: -30, elevationDeg: 12 } }));
    expect(render).toHaveBeenCalledWith(expect.objectContaining({ camera: { azimuthDeg: -30, elevationDeg: 12 } }));
  });

  it('passes a close-up target and frame size through', async () => {
    const { tool, render } = setup();
    const camera = { azimuthDeg: 10, elevationDeg: 5, target: [0, 0.05, 1.62], frameM: 0.5 };
    await tool.execute(request({ name: 'a', code: 'x', camera }));
    expect(render).toHaveBeenCalledWith(expect.objectContaining({ camera }));
  });

  it('declares the camera parameter in the tool schema', () => {
    const meta = new Reflector().get<ToolOptions>(TOOL_METADATA, BlenderRenderTool);
    const props = (meta.parameters as { properties: Record<string, { required?: string[] }> }).properties;
    expect(props['camera']?.required).toEqual(['azimuthDeg', 'elevationDeg']);
  });

  it.each([
    [{ name: 'a', code: 'x', camera: 'front' }, /Invalid camera/],
    [{ name: 'a', code: 'x', camera: { azimuthDeg: 181, elevationDeg: 10 } }, /Invalid camera/],
    [{ name: 'a', code: 'x', camera: { azimuthDeg: 0, elevationDeg: 81 } }, /Invalid camera/],
    [{ name: 'a', code: 'x', camera: { azimuthDeg: 0, elevationDeg: -11 } }, /Invalid camera/],
    [{ name: 'a', code: 'x', camera: { azimuthDeg: 0 } }, /Invalid camera/],
    [{ name: 'a', code: 'x', camera: { azimuthDeg: 0, elevationDeg: 0, target: [0, 1] } }, /Invalid camera/],
    [{ name: 'a', code: 'x', camera: { azimuthDeg: 0, elevationDeg: 0, target: [0, 1, 'x'] } }, /Invalid camera/],
    [{ name: 'a', code: 'x', camera: { azimuthDeg: 0, elevationDeg: 0, frameM: 0.01 } }, /Invalid camera/],
    [{ name: 'a', code: 'x', camera: { azimuthDeg: 0, elevationDeg: 0, frameM: 101 } }, /Invalid camera/],
    [{ name: '../x', code: 'x' }, /Invalid name/],
    [{ name: 'Chair', code: 'x' }, /Invalid name/],
    [{ name: 'a'.repeat(41), code: 'x' }, /Invalid name/],
    [{ name: 'a', code: '' }, /Invalid code/],
    [{ name: 'a', code: 'x'.repeat(100_001) }, /Invalid code/],
    [{ name: 'a', code: 'x', timeoutSec: 9 }, /Invalid timeoutSec/],
    [{ name: 'a', code: 'x', timeoutSec: 301 }, /Invalid timeoutSec/],
    [{ name: 'a', code: 'x', timeoutSec: 12.5 }, /Invalid timeoutSec/],
  ])('throws invalid arguments %#', async (args, error) => {
    const { tool, render } = setup();
    await expect(tool.execute(request(args))).rejects.toThrow(error);
    expect(render).not.toHaveBeenCalled();
  });
});
