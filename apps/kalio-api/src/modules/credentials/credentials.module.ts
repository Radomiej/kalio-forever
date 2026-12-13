import { Module } from '@nestjs/common';
import { ClaudeAuthController } from './claude-auth.controller';
import { ClaudeAuthService } from './claude-auth.service';
import { CredentialsController } from './credentials.controller';
import { REMOTE_LAUNCH_CREDENTIAL_PORT } from '@kalio/types';
import { CredentialsService } from './credentials.service';
import { RemoteLaunchCredentialAdapter } from './remote-launch.credential-adapter';
import { TimeoutSettingsService } from './timeout-settings.service';
import { VFSModule } from '../vfs/vfs.module';

@Module({
  imports: [VFSModule],
  controllers: [CredentialsController, ClaudeAuthController],
  providers: [CredentialsService, TimeoutSettingsService, ClaudeAuthService, RemoteLaunchCredentialAdapter,
    { provide: REMOTE_LAUNCH_CREDENTIAL_PORT, useExisting: RemoteLaunchCredentialAdapter }],
  exports: [CredentialsService, TimeoutSettingsService, ClaudeAuthService, REMOTE_LAUNCH_CREDENTIAL_PORT],
})
export class CredentialsModule {}
