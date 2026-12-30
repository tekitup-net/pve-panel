import { type ArgumentsHost, Catch, type ExceptionFilter, HttpException } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { PveError } from '../pve.js';

/** One shape for every error of the API: { error: "a sentence for the person" }. */
export function errorHandler(err: any, req: FastifyRequest, reply: FastifyReply) {
  if (err.validation) {
    return reply.code(400).send({ error: err.message });
  }
  if (err instanceof PveError) {
    req.log.warn({ status: err.statusCode, msg: err.message }, 'proxmox error');
    // Proxmox 4xx (e.g. bad parameter) pass through; auth problems and 5xx are
    // gateway errors. The message is usually useful ("VM 101 not running") and
    // never contains hosts or tokens.
    const code = err.statusCode >= 400 && err.statusCode < 500 && ![401, 403].includes(err.statusCode)
      ? err.statusCode
      : 502;
    return reply.code(code).send({ error: err.message });
  }
  const code = err.statusCode ?? 500;
  if (code >= 500) req.log.error(err);
  // Errors marked "expose" carry a message written for users, even when 5xx.
  return reply.code(code).send({
    error: code >= 500 && !err.expose ? 'Something went wrong on our side' : err.message,
  });
}

/**
 * A refusal that is answered as it is written: { error, ...more }. For a sentence that the person must read although
 * the code is 5xx, and for what a page reads beside the sentence to know what to show next.
 */
export class Refusal extends HttpException {
  constructor(status: number, message: string, readonly more: Record<string, unknown> = {}) {
    super(message, status);
  }
}

/** The routes written with NestJS answer errors exactly as the others do. */
@Catch()
export class ErrorsFilter implements ExceptionFilter {
  catch(err: unknown, host: ArgumentsHost) {
    const http = host.switchToHttp();
    if (err instanceof Refusal) {
      return http.getResponse<FastifyReply>().code(err.getStatus()).send({ error: err.message, ...err.more });
    }
    const known = err instanceof HttpException ? { statusCode: err.getStatus(), message: err.message } : err;
    return errorHandler(known, http.getRequest<FastifyRequest>(), http.getResponse<FastifyReply>());
  }
}
