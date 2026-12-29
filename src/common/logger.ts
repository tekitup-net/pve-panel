import type { LoggerService } from '@nestjs/common';
import type { FastifyBaseLogger } from 'fastify';

/** What NestJS has to say goes to the log of the server, in its format. Its start-up lines are details. */
export class ServerLogger implements LoggerService {
  constructor(private readonly to: FastifyBaseLogger) {}

  log(message: unknown, context?: string) { this.to.debug({ context }, String(message)); }
  debug(message: unknown, context?: string) { this.to.debug({ context }, String(message)); }
  verbose(message: unknown, context?: string) { this.to.trace({ context }, String(message)); }
  warn(message: unknown, context?: string) { this.to.warn({ context }, String(message)); }
  error(message: unknown, stack?: string, context?: string) { this.to.error({ context, stack }, String(message)); }
  fatal(message: unknown, stack?: string, context?: string) { this.to.fatal({ context, stack }, String(message)); }
}
