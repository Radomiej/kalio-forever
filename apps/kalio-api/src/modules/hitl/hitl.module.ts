import { Module } from '@nestjs/common';
import { JevDecisionsClient } from '../../common/jev-decisions.client';
import { DatabaseModule } from '../../database/database.module';
import { DecisionSettingsModule } from '../../common/decision-settings.module';
import { LLMModule } from '../llm/llm.module';
import { PersonaModule } from '../persona/persona.module';
import { SkillsModule } from '../skills/skills.module';
import { RelayModule } from '../relay/relay.module';
import { HitlConfigController } from './hitl-config.controller';
import { HitlConfigService } from './hitl-config.service';
import { HitlDecisionService } from './hitl-decision.service';
import { HitlJevService } from './hitl-jev.service';
import { HitlLocalDecisionService } from './hitl-local-decision.service';
import { HitlNotificationService } from './hitl-notification.service';
import { HitlPolicyService } from './hitl-policy.service';
import { SecurityPolicyController } from './security-policy.controller';
import { SecurityPolicyService } from './security-policy.service';
import { RouteDecisionAnswerRegistry } from './route-decision-answer.registry';
import { HitlRequestService } from './hitl-request.service';
import { AgentRuntimeModule } from '../agent-runtime/agent-runtime.module';

@Module({
  imports: [DatabaseModule, DecisionSettingsModule, AgentRuntimeModule, PersonaModule, SkillsModule, LLMModule, RelayModule],
  controllers: [HitlConfigController, SecurityPolicyController],
  providers: [HitlConfigService, HitlDecisionService, HitlJevService, HitlLocalDecisionService, JevDecisionsClient, HitlNotificationService, HitlPolicyService, SecurityPolicyService, HitlRequestService, RouteDecisionAnswerRegistry],
  exports: [HitlConfigService, HitlDecisionService, HitlNotificationService, HitlPolicyService, SecurityPolicyService, HitlRequestService, RouteDecisionAnswerRegistry],
})
export class HitlModule {}
