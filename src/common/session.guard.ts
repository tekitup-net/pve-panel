import { type CanActivate, type ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';

/**
 * Every NestJS route asks for a session: both applications set this guard for all their routes, so a new controller
 * is closed unless it says otherwise. The check itself is the one of auth.js; on the administration it only passes an
 * admin, because auth.js is registered there with that scope.
 */
@Injectable()
export class SessionGuard implements CanActivate {
  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<FastifyRequest>();
    const account = await req.server.accountOf(req);
    if (!account) throw new UnauthorizedException('Sign in to continue');
    req.account = account;
    return true;
  }
}
