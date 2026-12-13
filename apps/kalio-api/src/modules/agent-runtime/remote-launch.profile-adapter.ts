import { Injectable } from '@nestjs/common';
import type { ExecutionProfile, RemoteLaunchProfilePort } from '@kalio/types';
import { ExecutionProfileService } from './execution-profile.service';
import { DefaultExecutionProfileService } from './default-execution-profile.service';

@Injectable()
export class RemoteLaunchProfileAdapter implements RemoteLaunchProfilePort {
  constructor(private readonly profiles: ExecutionProfileService, private readonly defaults: DefaultExecutionProfileService) {}

  list(): Promise<ExecutionProfile[]> {
    return this.profiles.list();
  }
  defaultId(): Promise<string | null> {
    return this.defaults.getId();
  }
  async resolveDirect(credentialId: string, model: string): Promise<{ id: string }> {
    const profile = await this.profiles.resolveDirect({ credentialId, model });
    return { id: profile.id };
  }
}
