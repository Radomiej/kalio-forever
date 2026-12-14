import { describe, expect, it } from 'vitest';
import { serializeToolResultContent } from './llm-turn-tool-execution';

describe('serializeToolResultContent image references (T-08)', () => {
  const bytes = 'data:image/png;base64,aGVsbG8=';
  it.each(['image_generate', 'image_edit', 'image_view'])('persists %s results without image bytes', (tool) => {
    const result = { callId: 'c', status: 'success' as const, data: {
      output_type: 'image', path: 'images/a.png', vfs_session_id: 's1', image_url: bytes,
    } };
    const content = serializeToolResultContent(tool, result);
    expect(content).not.toContain('data:image');
    expect(JSON.parse(content)).toMatchObject({ image_url: '/api/sessions/s1/vfs/serve?path=images%2Fa.png', path: 'images/a.png' });
    expect(result.data.image_url).toBe(bytes);
  });
});
