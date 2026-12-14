import { describe, expect, it } from 'vitest';
import { isToolImageServeReference, readToolImage, toStoredToolImageData } from './tool-image-content';

const bytes = 'data:image/png;base64,iVBORw0KGgo=';
const generated = {
  image_url: bytes, path: 'images/mock up.png', vfs_session_id: 'arch-run_1-frontend_2',
  download_url: '/api/sessions/arch-run_1-frontend_2/vfs/download?path=images%2Fmock%20up.png', output_type: 'image',
};

describe('toStoredToolImageData', () => {
  it.each(['image_generate', 'image_edit', 'image_view'])('replaces %s bytes with a server-built serve reference', (tool) => {
    const stored = toStoredToolImageData(tool, generated) as Record<string, unknown>;
    expect(stored['image_url']).toBe('/api/sessions/arch-run_1-frontend_2/vfs/serve?path=images%2Fmock%20up.png');
    expect(JSON.stringify(stored)).not.toContain('data:image');
    expect(stored['path']).toBe('images/mock up.png');
  });

  it('does not mutate the live result that MCP/Codex consumers still read', () => {
    const live = { ...generated };
    toStoredToolImageData('image_generate', live);
    expect(live.image_url).toBe(bytes);
  });

  it('ignores a tool-supplied serve_url and derives the legacy VFS session from download_url', () => {
    const { vfs_session_id: _ignored, ...legacy } = generated;
    const stored = toStoredToolImageData('image_generate', { ...legacy, serve_url: '//evil.example/x.png' }) as Record<string, unknown>;
    expect(stored['image_url']).toBe('/api/sessions/arch-run_1-frontend_2/vfs/serve?path=images%2Fmock%20up.png');
  });

  it('drops the bytes for a marker when no VFS session is known', () => {
    const stored = toStoredToolImageData('image_view', { image_url: bytes, path: 'images/a.png', output_type: 'image' }) as Record<string, unknown>;
    expect(stored['image_url']).toBe('[inline binary omitted; path=images/a.png]');
  });

  it.each([
    ['mcp__server__image_generate', generated],
    ['image_generate', { ...generated, image_url: 'https://cdn.example/a.png' }],
    ['image_generate', 'plain text'],
  ])('leaves %s results untouched', (tool, data) => {
    expect(toStoredToolImageData(tool, data)).toBe(data);
  });

  it('keeps readToolImage reporting unavailable bytes for a stored reference', () => {
    const stored = toStoredToolImageData('image_generate', generated);
    expect(readToolImage('image_generate', stored)?.image).toBeUndefined();
  });
});

describe('isToolImageServeReference', () => {
  it.each([
    ['/api/sessions/abc_D-1/vfs/serve?path=images%2Fa.png', true],
    ['/api/sessions/../vfs/serve?path=x', false],
    ['//evil.example/api/sessions/a/vfs/serve?path=x', false],
    ['/api/sessions/a/vfs/download?path=x', false],
  ])('%s -> %s', (url, expected) => {
    expect(isToolImageServeReference(url)).toBe(expected);
  });
});
