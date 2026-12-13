import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import type { Request } from 'express';
import { DecisionAuthService, type DecisionAuthRequest } from './decision-auth.service';

export function decisionAuthRequest(request: Request): DecisionAuthRequest {
  return { ip: request.socket.remoteAddress, method: request.method, headers: request.headers };
}

@Injectable()
export class DecisionAuthGuard implements CanActivate {
  constructor(private readonly auth: DecisionAuthService) {}

  canActivate(context: ExecutionContext): boolean {
    if (context.getType() !== 'http') throw new UnauthorizedException({ code: 'DECISION_AUTH_REQUIRED' });
    const raw = context.switchToHttp().getRequest<Request>();
    if (!/^\/api\/(?:decision\/config|hitl\/config|runtime\/default-profile|updates\/apply|audit-log\/(?:retention(?:\/run)?|clear))\/?$/.test(raw.path)) throw new UnauthorizedException({ code: 'DECISION_AUTH_REQUIRED' });
    const request = decisionAuthRequest(raw);
    if (request.headers['authorization'] === undefined) this.auth.requireBrowserOrigin(request);
    // POST is only routed here for /api/updates/apply and is JSON-enforced below.
    if (!this.auth.isAuthorized(request, ['GET', 'PUT', 'POST'])) throw new UnauthorizedException({ code: 'DECISION_AUTH_REQUIRED' });
    if (request.method === 'PUT' || request.method === 'POST') this.auth.requireJson(request);
    return true;
  }
}
