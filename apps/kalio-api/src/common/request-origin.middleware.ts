import { ForbiddenException, Injectable, Logger, type MiddlewareConsumer, type NestMiddleware } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { ORIGIN_REFUSAL_MESSAGES, refuseForeignRequest } from './request-origin-policy';

@Injectable()
export class RequestOriginMiddleware implements NestMiddleware {
  private readonly logger = new Logger(RequestOriginMiddleware.name);

  use(request: Request, _response: Response, next: NextFunction): void {
    const refusal = refuseForeignRequest(request);
    if (!refusal) return next();
    this.logger.warn(`Refused ${request.method} ${request.path}: ${refusal} (host=${String(request.headers.host).slice(0, 120)}, origin=${String(request.headers.origin).slice(0, 120)})`);
    throw new ForbiddenException({ code: refusal, message: ORIGIN_REFUSAL_MESSAGES[refusal] });
  }
}

/** Every controller route; /health and the static UI are registered on the HTTP adapter and stay outside. */
export function applyRequestOriginPolicy(consumer: MiddlewareConsumer): void {
  consumer.apply(RequestOriginMiddleware).forRoutes('{*path}');
}
