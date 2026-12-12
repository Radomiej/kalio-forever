import { describe, expect, it } from 'vitest';
import { filterChatModels, isLikelyChatModel } from './llm-model-filter';

describe('llm-model-filter', () => {
  it.each([
    'gpt-image-1', 'dall-e-3', 'gpt-4o-mini-tts', 'gpt-4o-transcribe', 'whisper-1', 'gpt-realtime-1.5',
    'gpt-4o-audio-preview', 'text-embedding-3-small', 'omni-moderation-latest', 'gpt-4o-search-api', 'gpt-live-1.1',
    'gpt-healthcare-1',
  ])('hides non-chat model %s', (id) => {
    expect(isLikelyChatModel(id)).toBe(false);
  });

  it.each(['gpt-6.1-terra', 'claude-haiku-5-5', 'llama3.2', 'openai/gpt-4o-mini', 'deepseek-reasoner'])(
    'keeps chat model %s', (id) => {
      expect(isLikelyChatModel(id)).toBe(true);
    });

  it('preserves order, keeps the current value and shows everything on request', () => {
    const list = ['gpt-6.3', 'gpt-image-1', 'whisper-1', 'gpt-5'];
    expect(filterChatModels(list, false)).toEqual(['gpt-6.3', 'gpt-5']);
    expect(filterChatModels(list, false, 'whisper-1')).toEqual(['gpt-6.3', 'whisper-1', 'gpt-5']);
    expect(filterChatModels(list, true)).toEqual(list);
  });
});
