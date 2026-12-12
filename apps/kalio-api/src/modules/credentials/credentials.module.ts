import { Module } from '@nestjs/common';
import { ClaudeAuthController } from './claude-auth.controller';
import { ClaudeAuthService } from './claude-auth.service';
import { CredentialsController } from './credentials.controller';
import { CredentialsService } from './credentials.service';
import { TimeoutSettingsService } from './timeout-settings.service';

@Module({
  controllers: [CredentialsController, ClaudeAuthController],
  providers: [CredentialsService, TimeoutSettingsService, ClaudeAuthService],
  exports: [CredentialsService, TimeoutSettingsService, ClaudeAuthService],
})
export class CredentialsModule {}
