import { Injectable } from '@nestjs/common';

export type RouteDecisionAnswerResult = 'resumed' | 'stale' | 'invalid_option' | 'not_found';
export type RouteDecisionAnswerHandler = (input: { id: string; revision: number; optionId: string; source: string })
  => Promise<RouteDecisionAnswerResult>;

/**
 * Lets the chat module (Kalio Remote adapter) answer a router route decision without importing the
 * architecture module, which already imports chat (T-74). The architecture module registers the handler.
 */
@Injectable()
export class RouteDecisionAnswerRegistry {
  private handler: RouteDecisionAnswerHandler | undefined;

  register(handler: RouteDecisionAnswerHandler): void {
    this.handler = handler;
  }

  async answer(input: Parameters<RouteDecisionAnswerHandler>[0]): Promise<RouteDecisionAnswerResult> {
    return this.handler ? this.handler(input) : 'not_found';
  }
}
