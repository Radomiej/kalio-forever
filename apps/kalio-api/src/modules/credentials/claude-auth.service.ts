import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { mkdir } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { AppSettingsService } from '../../database/app-settings.service';
import { CredentialsService } from './credentials.service';
import {
  ANTHROPIC_PROVIDER,
  CLAUDE_AUTH_MODE_SETTING,
  ClaudeApiKeyMissingError,
  buildClaudeApiKeyEnvironment,
  buildClaudeSubscriptionEnvironment,
  parseClaudeAuthMode,
  type ClaudeAuthMode,
  type ClaudeEnvironment,
} from './claude-auth-env';

export type ClaudeRuntimeKind = 'agent-sdk' | 'cli';

@Injectable()
export class ClaudeAuthService {
  constructor(
    private readonly appSettings: AppSettingsService,
    private readonly credentials: CredentialsService,
    private readonly config: ConfigService,
  ) {}

  async getMode(): Promise<ClaudeAuthMode> {
    return parseClaudeAuthMode(await this.appSettings.get(CLAUDE_AUTH_MODE_SETTING));
  }

  async setMode(mode: ClaudeAuthMode): Promise<ClaudeAuthMode> {
    await this.appSettings.set(CLAUDE_AUTH_MODE_SETTING, mode);
    return mode;
  }

  async hasAnthropicCredential(): Promise<boolean> {
    return (await this.findAnthropicCredentialId()) !== null;
  }

  /**
   * Environment for a Claude process. Subscription mode keeps the historical behaviour: the Agent SDK
   * strips API credentials, the CLI inherits the process environment untouched.
   * @throws ClaudeApiKeyMissingError in apiKey mode without a saved Anthropic credential.
   */
  async resolveEnvironment(runtime: ClaudeRuntimeKind, base: NodeJS.ProcessEnv = process.env): Promise<ClaudeEnvironment> {
    if ((await this.getMode()) !== 'apiKey') {
      return runtime === 'agent-sdk' ? buildClaudeSubscriptionEnvironment(base) : { ...base };
    }
    const id = await this.findAnthropicCredentialId();
    const provider = id ? await this.credentials.getProviderConfigForCredential(id) : null;
    if (!provider?.apiKey) throw new ClaudeApiKeyMissingError();
    const configDir = this.configDir();
    await mkdir(configDir, { recursive: true });
    return buildClaudeApiKeyEnvironment(base, { apiKey: provider.apiKey, baseUrl: provider.baseUrl }, configDir);
  }

  /** Isolated Claude config dir next to the Kalio database, never the user's ~/.claude. */
  configDir(): string {
    const databasePath = this.config.get<string>('DATABASE_PATH', './data/kalio.db');
    return join(dirname(resolve(databasePath)), 'claude-config');
  }

  /** The active credential when it is Anthropic, otherwise the newest saved Anthropic credential. */
  private async findAnthropicCredentialId(): Promise<string | null> {
    const anthropic = (await this.credentials.findAll()).filter((credential) => credential.provider === ANTHROPIC_PROVIDER);
    if (anthropic.length === 0) return null;
    const activeId = await this.credentials.getActiveCredentialId();
    const active = anthropic.find((credential) => credential.id === activeId);
    return (active ?? [...anthropic].sort((a, b) => b.createdAt - a.createdAt)[0])?.id ?? null;
  }
}
