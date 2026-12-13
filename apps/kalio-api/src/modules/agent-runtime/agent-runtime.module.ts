import { Module } from '@nestjs/common';
import { EXECUTION_PROFILE_LOOKUP, NATIVE_IMAGE_GENERATOR, REMOTE_LAUNCH_PROFILE_PORT, type ExecutionProfileLookupPort } from '@kalio/types';
import { CodexImageGenerationService } from './codex-image-generation.service';
import { DatabaseModule } from '../../database/database.module';
import { CLIAgentModule } from '../cli-agent/cli-agent.module';
import { CredentialsModule } from '../credentials/credentials.module';
import { ExecutionProfileController } from './execution-profile.controller';
import { ExecutionProfileService } from './execution-profile.service';
import { CodexAppServerHost } from './codex-app-server.host';
import { CodexAppServerLLMSource } from './codex-app-server.llm-source';
import { ClaudeAgentSdkLLMSource } from './claude-agent-sdk.llm-source';
import { DevinApiClient } from './devin-api.client';
import { DevinApiLLMSource } from './devin-api.llm-source';
import { DevinIntegrationController } from './devin-integration.controller';
import { DevinCliIntegrationController } from './devin-cli-integration.controller';
import { DevinAcpHostRegistry } from './devin-cli-acp.host';
import { DevinCliModelCatalogService } from './devin-cli-model-catalog.service';
import { DevinCliCommandQueueService } from './devin-cli-command-queue.service';
import { DevinCliProbeService } from './devin-cli-probe.service';
import { DevinCliAcpLLMSource } from './devin-cli-acp.llm-source';
import { DevinCliPrintLLMSource } from './devin-cli-print.llm-source';
import { DevinPrintRunner } from './devin-cli-print.runner';
import { NativeApprovalService } from './native-approval.service';
import { NativeCliIntegrationController } from './native-cli-integration.controller';
import { CodexMcpPolicyService } from './codex-mcp-policy.service';
import { CodexNativeBoundarySettingsController } from './codex-native-boundary-settings.controller';
import { CodexNativeBoundarySettingsService } from './codex-native-boundary-settings.service';
import { DevinNativeToolsPolicyService } from './devin-native-tools-policy.service';
import { KalioMcpBridgeContextModule } from '../../common/kalio-mcp-bridge-context.module';
import { AuditModule } from '../chat/audit.module';
import { DefaultExecutionProfileService } from './default-execution-profile.service';
import { RemoteLaunchProfileAdapter } from './remote-launch.profile-adapter';
import { DefaultExecutionProfileController } from './default-execution-profile.controller';
import { resolveExecutionProfileId } from './execution-profile.utils';

export const executionProfileLookupProvider = {
  provide: EXECUTION_PROFILE_LOOKUP,
  inject: [ExecutionProfileService, DefaultExecutionProfileService],
  useFactory: (profiles: ExecutionProfileService, defaults: DefaultExecutionProfileService): ExecutionProfileLookupPort => ({
    assertEnabled: id => profiles.assertEnabled(id),
    getDefaultId: () => defaults.getId(),
    resolveId: resolveExecutionProfileId,
  }),
};

@Module({
  imports: [DatabaseModule, AuditModule, CLIAgentModule, CredentialsModule, KalioMcpBridgeContextModule],
  controllers: [CodexNativeBoundarySettingsController, DefaultExecutionProfileController, ExecutionProfileController, NativeCliIntegrationController, DevinIntegrationController, DevinCliIntegrationController],
  // Cross-module readers consume the shared identity port, not this service class.
  // Hydrates the synchronous native boundary policy before the API accepts requests.
  providers: [CodexNativeBoundarySettingsService, CodexImageGenerationService, { provide: NATIVE_IMAGE_GENERATOR, useExisting: CodexImageGenerationService }, executionProfileLookupProvider, RemoteLaunchProfileAdapter, { provide: REMOTE_LAUNCH_PROFILE_PORT, useExisting: RemoteLaunchProfileAdapter }, DefaultExecutionProfileService, ExecutionProfileService, CodexAppServerHost, CodexAppServerLLMSource, ClaudeAgentSdkLLMSource, DevinApiClient, DevinApiLLMSource, DevinAcpHostRegistry, DevinCliModelCatalogService, DevinCliCommandQueueService, DevinCliProbeService, DevinCliAcpLLMSource, DevinCliPrintLLMSource, DevinPrintRunner, NativeApprovalService, CodexMcpPolicyService, DevinNativeToolsPolicyService],
  exports: [NATIVE_IMAGE_GENERATOR, EXECUTION_PROFILE_LOOKUP, REMOTE_LAUNCH_PROFILE_PORT, DefaultExecutionProfileService, ExecutionProfileService, CodexAppServerHost, CodexAppServerLLMSource, ClaudeAgentSdkLLMSource, DevinApiClient, DevinApiLLMSource, DevinAcpHostRegistry, DevinCliModelCatalogService, DevinCliAcpLLMSource, DevinCliPrintLLMSource, NativeApprovalService, CodexMcpPolicyService, DevinNativeToolsPolicyService],
})
export class AgentRuntimeModule {}
