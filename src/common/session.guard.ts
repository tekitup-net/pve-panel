import { type CanActivate, type ExecutionContext, Injectable, SetMetadata, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { FastifyRequest } from 'fastify';

const PUBLIC = 'public';

/**
 * A route that answers without a session: signing in, and what a machine of ours asks. Written on the method, never
 * on a whole controller, so that a method added later is closed like every other one.
 */
export const Public = () => SetMetadata(PUBLIC, true);

/**
 * Every NestJS route asks for a session: both applications set this guard for all their routes, so a new controller
 * is closed unless a method says @Public(). The check itself is the one of auth/sessions.ts; on the administration it
 * only passes an admin, because it is registered there with that scope.
 */
@Injectable()
export class SessionGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (this.reflector.get<boolean>(PUBLIC, context.getHandler())) return true;
    const req = context.switchToHttp().getRequest<FastifyRequest>();
    const account = await req.server.accountOf(req);
    if (!account) throw new UnauthorizedException('Sign in to continue');
    req.account = account;
    return true;
  }
}
