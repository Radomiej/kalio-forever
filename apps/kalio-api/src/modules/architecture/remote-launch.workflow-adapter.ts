import { Injectable } from '@nestjs/common';
import type { RemoteLaunchWorkflowPort } from '@kalio/types';
import { ArchitectureRegistryService } from './architecture-registry.service';
import { ArchitectureRuntimeService } from './architecture-runtime.service';

@Injectable()
export class RemoteLaunchWorkflowAdapter implements RemoteLaunchWorkflowPort {
  constructor(private readonly registry: ArchitectureRegistryService, private readonly runtime: ArchitectureRuntimeService) {}

  list(): Array<{ id: string; name: string }> {
    return this.registry.findAll().map((schema) => ({ id: schema.id, name: schema.name }));
  }
  find(id: string): { id: string; name: string } | null {
    const schema = this.registry.findOne(id);
    return schema ? { id: schema.id, name: schema.name } : null;
  }
  async startRun(input: { schemaId: string; prompt: string; context: Record<string, unknown> }): Promise<void> {
    await this.runtime.createRunAsync({ schemaId: input.schemaId, prompt: input.prompt, slotOverrides: {},
      executionMode: 'subagent_execution', context: input.context });
  }
}
