import { Module } from '@nestjs/common';
import { PersonaController } from './persona.controller';
import { REMOTE_LAUNCH_PERSONA_PORT } from '@kalio/types';
import { PersonaService } from './persona.service';
import { RemoteLaunchPersonaAdapter } from './remote-launch.persona-adapter';

@Module({
  controllers: [PersonaController],
  providers: [PersonaService, RemoteLaunchPersonaAdapter, { provide: REMOTE_LAUNCH_PERSONA_PORT, useExisting: RemoteLaunchPersonaAdapter }],
  exports: [PersonaService, REMOTE_LAUNCH_PERSONA_PORT],
})
export class PersonaModule {}
