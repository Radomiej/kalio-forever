import { Module } from '@nestjs/common';
import { ChatModule } from '../chat/chat.module';
import { ArchitectureModule } from '../architecture/architecture.module';
import { RemoteRelayService } from './remote-relay.service';
import { RemoteRelayController } from './remote-relay.controller';
import { RemoteRelayControlGuard } from './remote-relay-control.guard';
import { RemoteSessionLaunchService } from './remote-session-launch.service';
import { PersonaModule } from '../persona/persona.module';
import { AgentRuntimeModule } from '../agent-runtime/agent-runtime.module';
import { CredentialsModule } from '../credentials/credentials.module';
import { AgentFlowModule } from '../agent-flow/agent-flow.module';

@Module({
  imports: [ChatModule, ArchitectureModule, PersonaModule, AgentRuntimeModule, CredentialsModule, AgentFlowModule],
  controllers: [RemoteRelayController],
  providers: [RemoteRelayService, RemoteSessionLaunchService, RemoteRelayControlGuard],
  exports: [RemoteRelayService],
})
export class RemoteRelayModule {}
