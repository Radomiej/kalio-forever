import { Controller, Get, HttpCode, Header, Post, Query, UseGuards } from '@nestjs/common';
import { DecisionAuthGuard } from '../../common/decision-auth.guard';
import { UpdatesService, type UpdateStatus } from './updates.service';

@Controller('updates')
export class UpdatesController {
  constructor(private readonly updates: UpdatesService) {}

  @Get('status')
  @Header('Cache-Control', 'no-store')
  status(@Query('refresh') refresh?: string): Promise<UpdateStatus> {
    return this.updates.getStatus(refresh === '1');
  }

  /** Replaces the running install, so it needs the same loopback + browser-origin + cookie proof as decision settings. */
  @Post('apply')
  @HttpCode(202)
  @UseGuards(DecisionAuthGuard)
  apply(): Promise<{ started: true; targetVersion: string; startedAt: number }> {
    return this.updates.apply();
  }
}
