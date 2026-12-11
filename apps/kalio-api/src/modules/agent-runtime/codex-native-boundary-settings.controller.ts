import { BadRequestException, Body, Controller, Get, Patch } from '@nestjs/common';
import { CodexNativeBoundarySettingsService } from './codex-native-boundary-settings.service';

@Controller('runtime/codex-native-boundary/settings')
export class CodexNativeBoundarySettingsController {
  constructor(private readonly settings: CodexNativeBoundarySettingsService) {}

  @Get()
  get() { return this.settings.get(); }

  @Patch()
  update(@Body() dto: { windowsReadModeEnabled?: unknown } | null) {
    if (typeof dto?.windowsReadModeEnabled !== 'boolean') {
      throw new BadRequestException('windowsReadModeEnabled must be a boolean.');
    }
    return this.settings.update(dto.windowsReadModeEnabled);
  }
}
