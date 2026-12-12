import { BadRequestException, Body, Controller, Get, Patch } from '@nestjs/common';
import { ClaudeAuthService } from './claude-auth.service';
import type { ClaudeAuthMode } from './claude-auth-env';

export interface ClaudeAuthSettings {
  mode: ClaudeAuthMode;
  hasAnthropicCredential: boolean;
}

@Controller('runtime/claude-auth/settings')
export class ClaudeAuthController {
  constructor(private readonly auth: ClaudeAuthService) {}

  @Get()
  get(): Promise<ClaudeAuthSettings> { return this.snapshot(); }

  @Patch()
  async update(@Body() dto: { mode?: unknown } | null): Promise<ClaudeAuthSettings> {
    if (dto?.mode !== 'subscription' && dto?.mode !== 'apiKey') {
      throw new BadRequestException('mode must be "subscription" or "apiKey".');
    }
    await this.auth.setMode(dto.mode);
    return this.snapshot();
  }

  private async snapshot(): Promise<ClaudeAuthSettings> {
    return { mode: await this.auth.getMode(), hasAnthropicCredential: await this.auth.hasAnthropicCredential() };
  }
}
