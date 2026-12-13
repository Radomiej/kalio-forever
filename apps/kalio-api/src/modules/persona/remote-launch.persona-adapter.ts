import { Injectable } from '@nestjs/common';
import type { RemoteLaunchPersonaOption, RemoteLaunchPersonaPort } from '@kalio/types';
import { PersonaService } from './persona.service';

@Injectable()
export class RemoteLaunchPersonaAdapter implements RemoteLaunchPersonaPort {
  constructor(private readonly personas: PersonaService) {}

  async list(): Promise<RemoteLaunchPersonaOption[]> {
    return (await this.personas.findAll()).map((persona) => ({
      id: persona.id, label: persona.name, ...(persona.executionProfileId ? { executionProfileId: persona.executionProfileId } : {}),
    }));
  }
}
