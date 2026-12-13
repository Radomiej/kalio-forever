import { describe, expect, it, vi } from 'vitest';
import { BadRequestException } from '@nestjs/common';
import { ClaudeAuthController } from './claude-auth.controller';

function controller(mode: 'subscription' | 'apiKey' = 'subscription') {
  const auth = { getMode: vi.fn(async () => mode), setMode: vi.fn(async () => mode), hasAnthropicCredential: vi.fn(async () => true) };
  return { auth, controller: new ClaudeAuthController(auth as never) };
}

describe('ClaudeAuthController', () => {
  it('reports the mode and whether an Anthropic credential exists', async () => {
    expect(await controller('apiKey').controller.get()).toEqual({ mode: 'apiKey', hasAnthropicCredential: true });
  });
  it('persists a valid mode and rejects anything else', async () => {
    const { auth, controller: c } = controller('apiKey');
    await c.update({ mode: 'apiKey' });
    expect(auth.setMode).toHaveBeenCalledWith('apiKey');
    await expect(c.update({ mode: 'oauth' })).rejects.toBeInstanceOf(BadRequestException);
    await expect(c.update(null)).rejects.toBeInstanceOf(BadRequestException);
  });
});
