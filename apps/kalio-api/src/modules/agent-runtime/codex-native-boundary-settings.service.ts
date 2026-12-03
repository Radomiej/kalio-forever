import { Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { AppSettingsService } from '../../database/app-settings.service';
import { CODEX_WINDOWS_READ_MODE_ENV, registerCodexWindowsReadMode } from './codex-native-boundary';

export const CODEX_WINDOWS_READ_MODE_SETTING = 'codex.windowsReadModeEnabled';

@Injectable()
export class CodexNativeBoundarySettingsService implements OnModuleInit, OnModuleDestroy {
  private enabled = false;
  private unregister?: () => void;

  constructor(private readonly appSettings: AppSettingsService) {}

  async onModuleInit(): Promise<void> {
    this.enabled = await this.appSettings.get(CODEX_WINDOWS_READ_MODE_SETTING) === 'true';
    this.unregister = registerCodexWindowsReadMode(() => this.enabled);
  }

  onModuleDestroy(): void { this.unregister?.(); }

  get() {
    const environmentOverride = process.env[CODEX_WINDOWS_READ_MODE_ENV] === 'deny-list';
    return {
      platform: process.platform,
      windowsReadModeEnabled: this.enabled,
      environmentOverride,
      effectiveWindowsReadMode: process.platform === 'win32' && (this.enabled || environmentOverride),
    };
  }

  async update(enabled: boolean) {
    await this.appSettings.set(CODEX_WINDOWS_READ_MODE_SETTING, String(enabled));
    this.enabled = enabled;
    return this.get();
  }
}
