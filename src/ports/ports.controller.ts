import { Body, Controller, Delete, Get, HttpCode, Param, Post, Req, Res } from '@nestjs/common';
import { RouteConfig, RouteSchema } from '@nestjs/platform-fastify';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { Public } from '../common/session.guard.js';
import type { SignedIn } from '../common/types.js';
import { onlyGateway } from '../sites/sites.service.js';
import { PortsService } from './ports.service.js';
import type { NewPort, PortAdded, PortList } from './ports.types.js';

@Controller('api')
export class PortsController {
  constructor(private readonly ports: PortsService) {}

  @Get('ports')
  list(@Req() req: SignedIn): PortList {
    return this.ports.list(req.account.id);
  }

  @Post('ports')
  @RouteConfig({ rateLimit: { max: 20, timeWindow: '1 minute' } })
  @RouteSchema({
    body: {
      type: 'object',
      required: ['vmid', 'target'],
      additionalProperties: false,
      properties: { vmid: { type: 'integer', minimum: 100 }, target: { type: 'integer' }, proto: { enum: ['tcp', 'udp', 'both'] } },
    },
  })
  add(@Req() req: SignedIn, @Body() ask: NewPort): Promise<PortAdded> {
    return this.ports.add(req, ask);
  }

  @Delete('ports/:port')
  @HttpCode(204)
  remove(@Req() req: SignedIn, @Param('port') port: string): void {
    this.ports.remove(req, Number(port) || 0);
  }

  // What the gateway asks, without a session. Only the gateway gets an answer.
  @Public()
  @Get('gateway/ports')
  @RouteConfig({ rateLimit: { max: 60, timeWindow: '1 minute' } })
  forGateway(@Req() req: FastifyRequest, @Res() reply: FastifyReply): void {
    onlyGateway(req.ip);
    reply.type('text/plain').send(this.ports.forGateway());
  }
}
