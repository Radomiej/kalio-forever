import { BadRequestException, Body, ConflictException, Controller, Get, NotFoundException, Param, Post, Query } from '@nestjs/common';
import type { RouteDecisionAnswer, RouteDecisionRequest } from '@kalio/types';
import { ArchitectureRouteDecisionService } from './architecture-route-decision.service';

/** Router ask_human decisions for the Home HITL inbox (T-74). Localhost-only like the rest of the REST API. */
@Controller('hitl/route-decisions')
export class ArchitectureRouteDecisionsController {
  constructor(private readonly decisions: ArchitectureRouteDecisionService) {}

  @Get()
  list(@Query('sessionId') sessionId?: string): Promise<RouteDecisionRequest[]> {
    return this.decisions.listPending(typeof sessionId === 'string' && sessionId ? sessionId : undefined);
  }

  @Post(':id/answer')
  async answer(@Param('id') id: string, @Body() body: RouteDecisionAnswer): Promise<{ status: 'resumed' }> {
    if (!body || !Number.isInteger(body.revision) || typeof body.optionId !== 'string' || !body.optionId) {
      throw new BadRequestException({ code: 'ROUTE_DECISION_INVALID' });
    }
    const result = await this.decisions.answer(id, body.revision, body.optionId, 'web');
    if (result === 'not_found') throw new NotFoundException({ code: 'ROUTE_DECISION_NOT_FOUND' });
    if (result === 'invalid_option') throw new BadRequestException({ code: 'ROUTE_DECISION_INVALID_OPTION' });
    if (result === 'stale') throw new ConflictException({ code: 'ROUTE_DECISION_STALE' });
    return { status: 'resumed' };
  }
}
