import { describe, expect, it } from 'vitest';
import { buildAnthropicMessages, buildAnthropicTools, sanitizeToolUseId } from './anthropic-message-mapper';

describe('buildAnthropicMessages', () => {
  it('lifts system messages into the top-level system string', () => {
    const out = buildAnthropicMessages([
      { role: 'system', content: 'A' },
      { role: 'user', content: 'hi' },
      { role: 'system', content: 'B' },
    ]);
    expect(out.system).toBe('A\n\nB');
    expect(out.messages).toEqual([{ role: 'user', content: [{ type: 'text', text: 'hi' }] }]);
  });

  it('maps assistant tool calls to tool_use and tool results to one user turn with tool_result first', () => {
    const out = buildAnthropicMessages([
      { role: 'user', content: 'go' },
      {
        role: 'assistant',
        content: '',
        toolCalls: [
          { id: 'call.1', name: 'a', args: { x: 1 } },
          { id: 'call_2', name: 'b', args: {} },
        ],
      },
      { role: 'tool', toolCallId: 'call.1', content: 'r1' },
      { role: 'tool', toolCallId: 'call_2', content: 'r2' },
      { role: 'user', content: 'next' },
    ]);
    expect(out.messages).toHaveLength(3);
    expect(out.messages[1]!.content).toEqual([
      { type: 'tool_use', id: 'call_1', name: 'a', input: { x: 1 } },
      { type: 'tool_use', id: 'call_2', name: 'b', input: {} },
    ]);
    expect(out.messages[2]!.role).toBe('user');
    expect(out.messages[2]!.content).toEqual([
      { type: 'tool_result', tool_use_id: 'call_1', content: 'r1' },
      { type: 'tool_result', tool_use_id: 'call_2', content: 'r2' },
      { type: 'text', text: 'next' },
    ]);
  });

  it('maps data-URL images to base64 sources and http URLs to url sources', () => {
    const out = buildAnthropicMessages([{
      role: 'user',
      content: [
        { type: 'text', text: 'look' },
        { type: 'image_url', image_url: { url: 'data:image/png;base64,AAA=' } },
        { type: 'image_url', image_url: { url: 'https://x.test/a.png' } },
      ],
    }]);
    expect(out.messages[0]!.content).toEqual([
      { type: 'text', text: 'look' },
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAA=' } },
      { type: 'image', source: { type: 'url', url: 'https://x.test/a.png' } },
    ]);
  });

  it('drops empty assistant turns and empty text blocks', () => {
    const out = buildAnthropicMessages([
      { role: 'user', content: 'a' },
      { role: 'assistant', content: '' },
    ]);
    expect(out.messages).toHaveLength(1);
  });
});

describe('buildAnthropicTools / ids', () => {
  it('maps tools to input_schema', () => {
    expect(buildAnthropicTools([{ name: 't', description: 'd', parameters: { properties: { a: { type: 'string' } } } }]))
      .toEqual([{ name: 't', description: 'd', input_schema: { type: 'object', properties: { a: { type: 'string' } } } }]);
  });

  it('sanitizes tool ids', () => {
    expect(sanitizeToolUseId('call:1/x')).toBe('call_1_x');
    expect(sanitizeToolUseId('')).toBe('toolu_unknown');
  });
});
